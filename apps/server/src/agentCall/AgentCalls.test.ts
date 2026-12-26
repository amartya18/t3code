import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AgentCallId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type CallUserResult } from "@t3tools/contracts/agentCall";
import {
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { VOICE_SESSION_GRACE_MS, VoiceSessions } from "../voice/VoiceSessions.ts";
import * as DirectApnsClient from "../relay/DirectApnsClient.ts";
import * as DirectApnsDevices from "../relay/DirectApnsDevices.ts";
import type { DirectApnsRequest, DirectPushDevice } from "../relay/directAgentActivityPolicy.ts";
import * as AgentCalls from "./AgentCalls.ts";

const CALLER = ThreadId.make("thread-1");
const HOME = ThreadId.make("home:hub");
const call = { reason: "The deploy needs your OK", opener: "Hi Amar, the deploy is waiting." };

const phone = (deviceId: string, voipToken?: string): DirectPushDevice => ({
  deviceId,
  apnsToken: "ab".repeat(32),
  apsEnvironment: "sandbox",
  bundleId: "com.example.t3code",
  platform: "ios",
  liveActivitiesEnabled: true,
  notificationsEnabled: true,
  notifyOnApproval: true,
  notifyOnInput: true,
  notifyOnCompletion: true,
  notifyOnFailure: true,
  ...(voipToken === undefined ? {} : { voipToken }),
});

const makePhones = (
  overrides: {
    readonly configured?: boolean;
    readonly devices?: Array<DirectPushDevice>;
    readonly respond?: (
      device: DirectPushDevice,
      request: DirectApnsRequest,
    ) => DirectApnsClient.DirectApnsSendResult;
  } = {},
) => {
  const phones = {
    configured: overrides.configured ?? true,
    devices: overrides.devices ?? [phone("iphone", "cd".repeat(32))],
    pushes: [] as Array<{ readonly deviceId: string; readonly request: DirectApnsRequest }>,
  };
  const respond = overrides.respond ?? (() => ({ outcome: "sent" }) as const);
  const layer = Layer.mergeAll(
    Layer.mock(DirectApnsClient.DirectApnsClient)({
      isConfigured: Effect.sync(() => phones.configured),
      send: ({ device, request }) =>
        Effect.sync(() => {
          phones.pushes.push({ deviceId: device.deviceId, request });
          return respond(device, request);
        }),
    }),
    Layer.mock(DirectApnsDevices.DirectApnsDevices)({
      list: Effect.sync(() => phones.devices),
      rejectVoipToken: ({ deviceId, voipToken }) =>
        Effect.sync(() => {
          phones.devices = phones.devices.map((device) =>
            device.deviceId === deviceId && device.voipToken === voipToken
              ? phone(deviceId)
              : device,
          );
        }),
    }),
  );
  return { phones, layer };
};

const makeThreads = (options: { failures?: number; stall?: boolean } = {}) => {
  const threads = {
    failures: options.failures ?? 0,
    dispatched: [] as Array<OrchestrationV2ServerCommand>,
    posted: Deferred.makeUnsafe<void>(),
  };
  const layer = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.succeed({
        id: threadId,
        title: "Fix the **flaky** checkout test in CI",
        deletedAt: null,
        archivedAt: null,
      } as unknown as OrchestrationV2ThreadShell),
    dispatch: (command) =>
      Effect.suspend(() => {
        if (threads.failures > 0) {
          threads.failures -= 1;
          return Effect.die("orchestrator unavailable");
        }
        threads.dispatched.push(command);
        return Deferred.succeed(threads.posted, undefined).pipe(
          Effect.andThen(options.stall === true ? Effect.never : Effect.succeed({} as never)),
        );
      }),
  });
  return { threads, layer };
};

const callsLayer = (
  baseDir: string,
  phones: Layer.Layer<DirectApnsClient.DirectApnsClient | DirectApnsDevices.DirectApnsDevices>,
  threads: Layer.Layer<ThreadManagement.ThreadManagementService>,
) =>
  AgentCalls.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        phones,
        NodeCrypto.layer,
        ServerConfig.layerTest(process.cwd(), baseDir),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("laptop13")),
        }),
        threads,
      ),
    ),
    Layer.provide(NodeServices.layer),
  );

const onServer = <A, E>(
  baseDir: string,
  use: (calls: AgentCalls.AgentCalls["Service"]) => Effect.Effect<A, E>,
  phones = makePhones().layer,
  threads = makeThreads().layer,
) =>
  Effect.scoped(
    Layer.build(callsLayer(baseDir, phones, threads)).pipe(
      Effect.flatMap((context) => use(Context.get(context, AgentCalls.AgentCalls))),
    ),
  );

const withServer = <A, E>(
  use: (calls: AgentCalls.AgentCalls["Service"]) => Effect.Effect<A, E>,
  phones = makePhones().layer,
  threads = makeThreads().layer,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agent-calls-" });
    return yield* onServer(baseDir, use, phones, threads);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const afterPendingSaves = (calls: AgentCalls.AgentCalls["Service"]) =>
  calls.report({
    callId: AgentCallId.make("00000000-0000-4000-8000-000000000000"),
    deviceId: "nobody",
    event: "connected",
  });

const ringing = (result: CallUserResult): AgentCallId => {
  if (result.status !== "ringing") throw new Error(`expected a ringing call, got ${result.status}`);
  return result.callId;
};

const stateOf = (calls: AgentCalls.AgentCalls["Service"], callId: AgentCallId) =>
  calls.watch(callId).pipe(
    Stream.runHead,
    Effect.map((status) => (status._tag === "Some" ? status.value : undefined)),
  );

it.effect("a repeated answer or report from the answering phone changes nothing", () =>
  withServer((calls) =>
    Effect.gen(function* () {
      const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
      const first = yield* calls.answer({ callId, deviceId: "iphone" });
      const again = yield* calls.answer({ callId, deviceId: "iphone" });
      expect(first).toEqual({
        kind: "ok",
        callerThreadId: CALLER,
        callerName: "Fix the flaky checkout test in",
        ...call,
      });
      expect(again).toEqual(first);

      yield* calls.report({ callId, deviceId: "iphone", event: "connected" });
      yield* calls.report({ callId, deviceId: "iphone", event: "connected" });
      expect(yield* stateOf(calls, callId)).toEqual({
        state: "connected",
      });

      yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "completed" });
      yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "completed" });
      expect(yield* stateOf(calls, callId)).toEqual({
        state: "ended",
        endReason: "completed",
      });
    }),
  ),
);

it.effect("the first of two phones to answer takes the call", () =>
  withServer((calls) =>
    Effect.gen(function* () {
      const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
      const watched = yield* calls
        .watch(callId)
        .pipe(Stream.runCollect, Effect.forkChild({ startImmediately: true }));
      const [phone, pad] = yield* Effect.all(
        [calls.answer({ callId, deviceId: "iphone" }), calls.answer({ callId, deviceId: "ipad" })],
        { concurrency: "unbounded" },
      );
      expect([phone.kind, pad.kind].sort()).toEqual(["gone", "ok"]);
      const loser = phone.kind === "gone" ? phone : pad;
      expect(loser).toEqual({ kind: "gone", state: "connecting" });

      const winner = phone.kind === "ok" ? "iphone" : "ipad";
      const other = winner === "iphone" ? "ipad" : "iphone";
      yield* calls.report({ callId, deviceId: other, event: "ended", endReason: "declined" });
      yield* calls.report({ callId, deviceId: winner, event: "ended", endReason: "failed" });
      expect(yield* stateOf(calls, callId)).toEqual({
        state: "ended",
        endReason: "failed",
      });
      expect((yield* Fiber.join(watched)).map((status) => status.state)).toEqual([
        "ringing",
        "connecting",
        "ended",
      ]);
    }),
  ),
);

const twoPhones = () =>
  makePhones({ devices: [phone("iphone", "cd".repeat(32)), phone("ipad", "ef".repeat(32))] });

it.effect("one phone turning a call away leaves it ringing on the others", () =>
  withServer(
    (calls) =>
      Effect.gen(function* () {
        const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
        yield* calls.report({ callId, deviceId: "ipad", event: "ended", endReason: "filtered" });
        yield* calls.report({ callId, deviceId: "ipad", event: "ended", endReason: "busy" });
        expect(yield* stateOf(calls, callId)).toEqual({ state: "ringing" });
        expect(yield* calls.answer({ callId, deviceId: "iphone" })).toMatchObject({ kind: "ok" });
      }),
    twoPhones().layer,
  ),
);

it.effect("a decline on any phone ends the call on every phone", () =>
  withServer(
    (calls) =>
      Effect.gen(function* () {
        const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
        yield* calls.report({ callId, deviceId: "ipad", event: "ended", endReason: "declined" });
        expect(yield* stateOf(calls, callId)).toEqual({ state: "ended", endReason: "declined" });
      }),
    twoPhones().layer,
  ),
);

it.effect("a call every phone turned away ends with the reason that says most", () =>
  withServer(
    (calls) =>
      Effect.gen(function* () {
        const missed = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
        yield* calls.report({
          callId: missed,
          deviceId: "ipad",
          event: "ended",
          endReason: "filtered",
        });
        yield* calls.report({
          callId: missed,
          deviceId: "iphone",
          event: "ended",
          endReason: "missed",
        });
        expect(yield* stateOf(calls, missed)).toEqual({ state: "ended", endReason: "missed" });

        const busy = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
        yield* calls.report({
          callId: busy,
          deviceId: "iphone",
          event: "ended",
          endReason: "busy",
        });
        yield* TestClock.adjust("50 seconds");
        yield* afterPendingSaves(calls);
        expect(yield* stateOf(calls, busy)).toEqual({ state: "ended", endReason: "busy" });
      }),
    twoPhones().layer,
  ),
);

it.effect("a phone the push never reached doesn't hold the call open", () =>
  withServer(
    (calls) =>
      Effect.gen(function* () {
        const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
        yield* calls.report({ callId, deviceId: "ipad", event: "ended", endReason: "filtered" });
        expect(yield* stateOf(calls, callId)).toEqual({ state: "ended", endReason: "filtered" });
      }),
    makePhones({
      devices: [phone("iphone", "cd".repeat(32)), phone("ipad", "ef".repeat(32))],
      respond: (device) =>
        device.deviceId === "iphone"
          ? { outcome: "error", removeToken: false }
          : { outcome: "sent" },
    }).layer,
  ),
);

it.effect("an ended call ignores every later answer and report", () =>
  withServer((calls) =>
    Effect.gen(function* () {
      const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
      yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "declined" });
      yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "missed" });
      yield* calls.report({ callId, deviceId: "iphone", event: "connected" });
      expect(yield* calls.answer({ callId, deviceId: "iphone" })).toEqual({
        kind: "gone",
        state: "ended",
        endReason: "declined",
      });
      yield* TestClock.adjust("2 minutes");
      expect(yield* stateOf(calls, callId)).toEqual({ state: "ended", endReason: "declined" });
    }),
  ),
);

it.effect("a call nobody answers or reports is missed after its ring window", () =>
  withServer((calls) =>
    Effect.gen(function* () {
      const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
      const watched = yield* calls.watch(callId).pipe(Stream.runCollect, Effect.forkChild);
      yield* TestClock.adjust("40 seconds");
      expect(yield* stateOf(calls, callId)).toEqual({ state: "ringing" });
      yield* TestClock.adjust("10 seconds");
      expect(yield* Fiber.join(watched)).toEqual([
        { state: "ringing" },
        { state: "ended", endReason: "missed" },
      ]);
    }),
  ),
);

it.effect("an answered call fails when the phone never reports it connected", () =>
  withServer((calls) =>
    Effect.gen(function* () {
      const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
      yield* calls.answer({ callId, deviceId: "iphone" });
      yield* TestClock.adjust("46 seconds");
      expect(yield* stateOf(calls, callId)).toEqual({
        state: "ended",
        endReason: "failed",
      });
    }),
  ),
);

it.effect("a connected call keeps its relay peer through the grace period", () =>
  withServer((calls) =>
    Effect.gen(function* () {
      const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
      yield* calls.answer({ callId, deviceId: "iphone" });
      const sessions = yield* VoiceSessions;
      const voiceThreadId = ThreadId.make("voice:connected");
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* calls.voiceSession({ voiceThreadId, peer: CALLER });
          yield* calls.report({ callId, deviceId: "iphone", event: "connected", voiceThreadId });
          yield* TestClock.adjust("5 minutes");
          expect(sessions.peerOf(voiceThreadId)).toBe(CALLER);
          expect((yield* stateOf(calls, callId))?.state).toBe("connected");
        }),
      );
      yield* TestClock.adjust(VOICE_SESSION_GRACE_MS - 1);
      expect(sessions.peerOf(voiceThreadId)).toBe(CALLER);
      yield* TestClock.adjust(1);
      expect(sessions.peerOf(voiceThreadId)).toBeUndefined();
      expect(yield* stateOf(calls, callId)).toEqual({
        state: "ended",
        endReason: "completed",
      });
    }),
  ).pipe(Effect.provideService(VoiceSessions, VoiceSessions.defaultValue())),
);

it.effect("a restarted server ends the calls it can no longer finish", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agent-calls-" });
    const [missed, stillRinging] = yield* onServer(baseDir, (calls) =>
      Effect.gen(function* () {
        const first = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
        yield* calls.report({
          callId: first,
          deviceId: "iphone",
          event: "ended",
          endReason: "busy",
        });
        const second = ringing(
          yield* calls.place({ callerThreadId: CALLER, ...call, clientRequestId: "again" }),
        );
        return [first, second] as const;
      }),
    );
    yield* TestClock.adjust("10 minutes");
    yield* onServer(baseDir, (calls) =>
      Effect.gen(function* () {
        yield* TestClock.adjust("1 millis");
        expect(yield* stateOf(calls, missed)).toEqual({ state: "ended", endReason: "busy" });
        const ended = yield* calls.watch(stillRinging).pipe(Stream.runLast);
        expect(ended._tag === "Some" ? ended.value : undefined).toEqual({
          state: "ended",
          endReason: "missed",
        });
        expect(
          yield* calls.place({ callerThreadId: CALLER, ...call, clientRequestId: "again" }),
        ).toEqual({ status: "ringing", callId: stillRinging });
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a restarted server knows a connected call's voice peer for the grace", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agent-calls-" });
    const voiceThreadId = ThreadId.make("voice-1");
    yield* onServer(baseDir, (calls) =>
      Effect.gen(function* () {
        const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
        yield* calls.answer({ callId, deviceId: "iphone" });
        yield* calls.report({ callId, deviceId: "iphone", event: "connected", voiceThreadId });
      }),
    );
    const restarted = VoiceSessions.defaultValue();
    yield* onServer(baseDir, () => Effect.void).pipe(
      Effect.provideService(VoiceSessions, restarted),
    );
    expect(restarted.peerOf(voiceThreadId)).toBe(CALLER);
    yield* TestClock.adjust(VOICE_SESSION_GRACE_MS);
    expect(restarted.peerOf(voiceThreadId)).toBeUndefined();
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a call is busy while another call or a voice session is live", () =>
  withServer((calls) =>
    Effect.gen(function* () {
      const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
      expect((yield* calls.place({ callerThreadId: HOME, ...call })).status).toBe("busy");
      yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "declined" });

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* calls.voiceSession({ voiceThreadId: "voice:test", peer: undefined });
          expect((yield* calls.place({ callerThreadId: HOME, ...call })).status).toBe("busy");
        }),
      );
      const fromHome = ringing(yield* calls.place({ callerThreadId: HOME, ...call }));
      expect(yield* calls.answer({ callId: fromHome, deviceId: "iphone" })).toMatchObject({
        kind: "ok",
        callerName: "Home",
      });
    }),
  ),
);

it.effect("a call rings every phone that lets agents call it, with only what CallKit needs", () => {
  const { phones, layer } = makePhones({
    devices: [phone("iphone", "cd".repeat(32)), phone("ipad"), phone("mini", "ef".repeat(32))],
  });
  return withServer(
    (calls) =>
      Effect.gen(function* () {
        const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
        expect(phones.pushes.map((push) => push.deviceId).sort()).toEqual(["iphone", "mini"]);
        expect(phones.pushes[0]?.request).toEqual({
          pushType: "voip",
          token: "cd".repeat(32),
          priority: "10",
          apnsId: callId,
          payload: {
            callId,
            callerName: "Fix the flaky checkout test in",
            callerThreadId: CALLER,
            environmentId: "laptop13",
            expiresAt: "1970-01-01T00:00:30.000Z",
          },
        });
      }),
    layer,
  );
});

it.effect("nothing rings without a callable phone or this server's own APNs key", () => {
  const unconfigured = makePhones({ configured: false });
  const noVoip = makePhones({ devices: [phone("iphone")] });
  return Effect.gen(function* () {
    for (const { phones, layer } of [unconfigured, noVoip]) {
      yield* withServer(
        (calls) =>
          Effect.gen(function* () {
            expect((yield* calls.place({ callerThreadId: CALLER, ...call })).status).toBe(
              "not_allowed",
            );
            expect(phones.pushes).toEqual([]);
          }),
        layer,
      );
    }
  });
});

it.effect("a call APNs refuses everywhere fails at once and forgets the dead VoIP token", () => {
  const { phones, layer } = makePhones({
    respond: () => ({
      outcome: "rejected",
      status: 400,
      reason: "BadDeviceToken",
      removeToken: true,
    }),
  });
  return withServer(
    (calls) =>
      Effect.gen(function* () {
        expect((yield* calls.place({ callerThreadId: CALLER, ...call })).status).toBe("failed");
        expect(phones.devices[0]?.voipToken).toBeUndefined();
        expect((yield* calls.place({ callerThreadId: CALLER, ...call })).status).toBe(
          "not_allowed",
        );
      }),
    layer,
  );
});

const outcomes = (dispatched: ReadonlyArray<OrchestrationV2ServerCommand>) =>
  dispatched.flatMap((command) =>
    command.type === "message.dispatch"
      ? [
          {
            commandId: command.commandId,
            threadId: command.threadId,
            summary: command.notification?.summary,
            text: command.text,
          },
        ]
      : [],
  );

it.effect("a missed call posts one outcome to its thread and one alert to the phone", () => {
  const { phones, layer: phoneLayer } = makePhones();
  const { threads, layer: threadLayer } = makeThreads();
  return withServer(
    (calls) =>
      Effect.gen(function* () {
        const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
        yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "missed" });
        yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "missed" });
        yield* TestClock.adjust("2 minutes");
        yield* Deferred.await(threads.posted);
        expect(outcomes(threads.dispatched)).toEqual([
          {
            commandId: `agent-call:${callId}`,
            threadId: CALLER,
            summary: "Missed the call",
            text: `Call outcome: The user didn't answer your call. Their phone shows that you tried to call. You called because: "${call.reason}"`,
          },
        ]);
        const alerts = phones.pushes.filter((push) => push.request.pushType === "alert");
        expect(alerts).toHaveLength(1);
        expect(alerts[0]?.request.payload).toMatchObject({
          aps: {
            alert: { title: "Fix the flaky checkout test in tried to call", body: call.reason },
          },
        });
      }),
    phoneLayer,
    threadLayer,
  );
});

it.effect.each([
  {
    name: "notifications are off",
    devices: [{ ...phone("iphone", "cd".repeat(32)), notificationsEnabled: false }],
    alert: { outcome: "sent" },
  },
  {
    name: "Apple refuses the alert",
    devices: [phone("iphone", "cd".repeat(32))],
    alert: { outcome: "rejected", status: 400, reason: "BadDeviceToken", removeToken: false },
  },
] as const)("a missed call doesn't claim the phone shows it when $name", ({ devices, alert }) => {
  const { threads, layer: threadLayer } = makeThreads();
  return withServer(
    (calls) =>
      Effect.gen(function* () {
        const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
        yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "filtered" });
        yield* TestClock.adjust("2 minutes");
        yield* Deferred.await(threads.posted);
        expect(outcomes(threads.dispatched).map((outcome) => outcome.text)).toEqual([
          `Call outcome: Focus silenced your call on the user's phone, so it didn't ring. You called because: "${call.reason}"`,
        ]);
      }),
    makePhones({
      devices: [...devices],
      respond: (_device, request) => (request.pushType === "alert" ? alert : { outcome: "sent" }),
    }).layer,
    threadLayer,
  );
});

it.effect("a missed call whose outcome is retried after a restart alerts the phone once", () => {
  const first = makePhones();
  const second = makePhones();
  const failing = makeThreads({ failures: 1 });
  const working = makeThreads();
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agent-calls-" });
    yield* onServer(
      baseDir,
      (calls) =>
        Effect.gen(function* () {
          const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
          yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "missed" });
          yield* TestClock.adjust("1 millis");
          yield* afterPendingSaves(calls);
        }),
      first.layer,
      failing.layer,
    );
    yield* onServer(
      baseDir,
      (calls) => TestClock.adjust("1 millis").pipe(Effect.andThen(afterPendingSaves(calls))),
      second.layer,
      working.layer,
    );
    const alerts = [...first.phones.pushes, ...second.phones.pushes].filter(
      (push) => push.request.pushType === "alert",
    );
    expect(alerts).toHaveLength(1);
    expect(outcomes(working.threads.dispatched).map((outcome) => outcome.text)).toEqual([
      `Call outcome: The user didn't answer your call. Their phone shows that you tried to call. You called because: "${call.reason}"`,
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
});

it.effect("a server stopped while posting a missed call's outcome alerts the phone once", () => {
  const first = makePhones();
  const second = makePhones();
  const stalled = makeThreads({ stall: true });
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agent-calls-" });
    yield* onServer(
      baseDir,
      (calls) =>
        Effect.gen(function* () {
          const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
          yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "missed" });
          yield* TestClock.adjust("1 millis");
          yield* Deferred.await(stalled.threads.posted);
        }),
      first.layer,
      stalled.layer,
    );
    yield* onServer(
      baseDir,
      (calls) => TestClock.adjust("1 millis").pipe(Effect.andThen(afterPendingSaves(calls))),
      second.layer,
    );
    const alerts = [...first.phones.pushes, ...second.phones.pushes].filter(
      (push) => push.request.pushType === "alert",
    );
    expect(alerts).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
});

it.effect("a completed call's outcome points to the voice thread, and sends no alert", () => {
  const { phones, layer: phoneLayer } = makePhones();
  const { threads, layer: threadLayer } = makeThreads();
  return withServer(
    (calls) =>
      Effect.gen(function* () {
        const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
        yield* calls.answer({ callId, deviceId: "iphone" });
        yield* calls.report({
          callId,
          deviceId: "iphone",
          event: "connected",
          voiceThreadId: ThreadId.make("voice-1"),
        });
        yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "completed" });
        yield* TestClock.adjust("1 millis");
        const [outcome] = outcomes(threads.dispatched);
        expect(outcome?.summary).toBe("Call ended");
        expect(outcome?.text).toContain("t3-thread://");
        expect(outcome?.text).toContain("voice-1");
        expect(phones.pushes.filter((push) => push.request.pushType === "alert")).toEqual([]);
      }),
    phoneLayer,
    threadLayer,
  );
});

it.effect("an outcome that could not be posted is posted once after a restart", () => {
  const first = makeThreads({ failures: 1 });
  const second = makeThreads();
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agent-calls-" });
    const callId = yield* onServer(
      baseDir,
      (calls) =>
        Effect.gen(function* () {
          const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
          yield* calls.report({
            callId,
            deviceId: "iphone",
            event: "ended",
            endReason: "declined",
          });
          yield* TestClock.adjust("1 millis");
          return callId;
        }),
      makePhones().layer,
      first.layer,
    );
    expect(first.threads.dispatched).toEqual([]);
    for (const _restart of [1, 2]) {
      yield* onServer(
        baseDir,
        (calls) => TestClock.adjust("1 millis").pipe(Effect.andThen(afterPendingSaves(calls))),
        makePhones().layer,
        second.layer,
      );
    }
    expect(outcomes(second.threads.dispatched).map((outcome) => outcome.commandId)).toEqual([
      `agent-call:${callId}`,
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
});

it.effect("a call that never rang still posts one outcome saying so", () => {
  const { threads, layer: threadLayer } = makeThreads();
  return withServer(
    (calls) =>
      Effect.gen(function* () {
        expect((yield* calls.place({ callerThreadId: CALLER, ...call })).status).toBe("failed");
        yield* TestClock.adjust("2 minutes");
        expect(outcomes(threads.dispatched).map((outcome) => outcome.text)).toEqual([
          `Call outcome: Your call failed: it never reached the user's phone, so nothing rang. You called because: "${call.reason}"`,
        ]);
      }),
    makePhones({ respond: () => ({ outcome: "error", removeToken: false }) }).layer,
    threadLayer,
  );
});
