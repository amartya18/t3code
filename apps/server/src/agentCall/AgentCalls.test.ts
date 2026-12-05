import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type AgentCallId,
  type CallUserResult,
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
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
    readonly respond?: (device: DirectPushDevice) => DirectApnsClient.DirectApnsSendResult;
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
          return respond(device);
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

const callsLayer = (
  baseDir: string,
  phones: Layer.Layer<DirectApnsClient.DirectApnsClient | DirectApnsDevices.DirectApnsDevices>,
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
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (threadId) =>
            Effect.succeed({
              id: threadId,
              title: "Fix the **flaky** checkout test in CI",
            } as unknown as OrchestrationV2ThreadShell),
        }),
      ),
    ),
    Layer.provide(NodeServices.layer),
  );

/** Runs `use` against a server started on `baseDir`; the server stops when it returns. */
const onServer = <A, E>(
  baseDir: string,
  use: (calls: AgentCalls.AgentCalls["Service"]) => Effect.Effect<A, E>,
  phones = makePhones().layer,
) =>
  Effect.scoped(
    Layer.build(callsLayer(baseDir, phones)).pipe(
      Effect.flatMap((context) => use(Context.get(context, AgentCalls.AgentCalls))),
    ),
  );

const withServer = <A, E>(
  use: (calls: AgentCalls.AgentCalls["Service"]) => Effect.Effect<A, E>,
  phones = makePhones().layer,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agent-calls-" });
    return yield* onServer(baseDir, use, phones);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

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
        answeredByDeviceId: "iphone",
      });

      yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "completed" });
      yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "completed" });
      expect(yield* stateOf(calls, callId)).toEqual({
        state: "ended",
        endReason: "completed",
        answeredByDeviceId: "iphone",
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
        answeredByDeviceId: winner,
      });
      expect((yield* Fiber.join(watched)).map((status) => status.state)).toEqual([
        "ringing",
        "connecting",
        "ended",
      ]);
    }),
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
        answeredByDeviceId: "iphone",
      });
    }),
  ),
);

it.effect("a connected call completes once no voice session has been open for a minute", () =>
  withServer((calls) =>
    Effect.gen(function* () {
      const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
      yield* calls.answer({ callId, deviceId: "iphone" });
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* calls.voiceSession;
          yield* calls.report({ callId, deviceId: "iphone", event: "connected" });
          yield* TestClock.adjust("5 minutes");
          expect((yield* stateOf(calls, callId))?.state).toBe("connected");
        }),
      );
      yield* TestClock.adjust("61 seconds");
      expect(yield* stateOf(calls, callId)).toEqual({
        state: "ended",
        endReason: "completed",
        answeredByDeviceId: "iphone",
      });
    }),
  ),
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
        expect(yield* stateOf(calls, stillRinging)).toEqual({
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

it.effect("a call is busy while another call or a voice session is live", () =>
  withServer((calls) =>
    Effect.gen(function* () {
      const callId = ringing(yield* calls.place({ callerThreadId: CALLER, ...call }));
      expect((yield* calls.place({ callerThreadId: HOME, ...call })).status).toBe("busy");
      yield* calls.report({ callId, deviceId: "iphone", event: "ended", endReason: "declined" });

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* calls.voiceSession;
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

it("names the caller after its thread, without Markdown or ids", () => {
  expect(AgentCalls.callerNameFor(HOME, "anything")).toBe("Home");
  expect(AgentCalls.callerNameFor(CALLER, "New thread")).toBe("T3 agent");
  expect(AgentCalls.callerNameFor(CALLER, undefined)).toBe("T3 agent");
  expect(AgentCalls.callerNameFor(CALLER, "Review [PR #81](https://x) `3b2dd4195b` voice")).toBe(
    "Review PR voice",
  );
  expect(
    AgentCalls.callerNameFor(CALLER, "Thread 0d6f1c62-3b1e-4f0a-9b55-6f0e2b1c9a10 cleanup"),
  ).toBe("Thread cleanup");
  expect(
    AgentCalls.callerNameFor(CALLER, "Investigate why the release workflow keeps getting disabled"),
  ).toBe("Investigate why the release");
});
