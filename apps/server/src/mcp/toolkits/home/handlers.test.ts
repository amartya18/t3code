import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import {
  AgentCallId,
  EnvironmentId,
  type FleetInvokeInput,
  HomeUnavailableError,
  RunId,
  ThreadId,
  type OrchestratorMcpThreadSendResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { McpSchema, McpServer } from "effect/ai";
import * as TestClock from "effect/testing/TestClock";

import * as AgentCalls from "../../../agentCall/AgentCalls.ts";
import * as FleetService from "../../../home/FleetService.ts";
import * as HomeService from "../../../home/HomeService.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as RemoteDelegation from "../../../peer/RemoteDelegation.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as VoiceSendHold from "../../../voice/VoiceSendHold.ts";
import { VOICE_SESSION_GRACE_MS, VoiceThreads } from "../../../orchestration-v2/VoiceThreads.ts";
import { HomeToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("hub");
const homeThreadId = ThreadId.make("home:1");
const offNote = "Home is off on hub.";

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "home-send", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "home-send", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const clientScope = (
  caller: Partial<McpInvocationContext.McpClientCaller> = {},
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "client:claude-ai",
  thread: undefined,
  client: { sessionId: "claude-ai", label: "claude.ai", access: "full-access", ...caller },
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
});

const homeScope: McpInvocationContext.McpInvocationScope = {
  ...clientScope(),
  client: undefined,
  thread: {
    threadId: homeThreadId,
    providerSessionId: "home-session",
    providerInstanceId: McpToolAccessTestkit.liveThreadShell(homeThreadId).providerInstanceId,
  },
};

const voiceThreadId = ThreadId.make("voice-call");
const voiceRunId = RunId.make("run:voice");
const voiceScope: McpInvocationContext.McpInvocationScope = {
  ...homeScope,
  thread: { ...homeScope.thread!, threadId: voiceThreadId },
};

const watchedHold = Effect.gen(function* () {
  const hold = yield* VoiceSendHold.make;
  const waits = yield* Deferred.make<Fiber.Fiber<boolean>>();
  return {
    hold: VoiceSendHold.VoiceSendHold.of({
      set: hold.set,
      wait: (callId) =>
        Effect.forkChild(hold.wait(callId), { startImmediately: true }).pipe(
          Effect.tap((wait) => Deferred.succeed(waits, wait)),
          Effect.flatMap(Fiber.join),
        ),
    }),
    parked: Effect.map(Deferred.await(waits), (wait) => expect(wait.pollUnsafe()).toBeUndefined()),
  };
});

const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

/** Home's thread, and an orchestrator that records each command id once, as its receipts do. */
const setup = (options: {
  readonly home: "on" | "off";
  readonly delivery?: OrchestratorMcpThreadSendResult["delivery"];
  readonly hold?: VoiceSendHold.VoiceSendHold["Service"];
  readonly voiceRun?: { current: RunId | null; stopAsked?: boolean };
  readonly placedCalls?: ReadonlyArray<{
    readonly id: AgentCallId;
    readonly voiceThreadId: ThreadId;
    readonly callerThreadId: ThreadId;
  }>;
}) => {
  const sent = new Map<string, ThreadManagement.ThreadManagementSendInput>();
  const fleet: Array<FleetInvokeInput> = [];
  const shell = McpToolAccessTestkit.liveThreadShell(homeThreadId);
  const layer = Layer.mergeAll(
    McpHttpServer.layerHomeToolkit,
    McpHttpServer.layerOrchestratorToolkit,
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(
      Layer.mock(HomeService.HomeService)({
        isHome: (threadId) => Effect.succeed(options.home === "on" && threadId === homeThreadId),
        liveThreadId:
          options.home === "on"
            ? Effect.succeed(homeThreadId)
            : Effect.fail(new HomeUnavailableError({ message: offNote })),
      }),
    ),
    Layer.provide(
      Layer.mock(FleetService.FleetService)({
        execute: (input) => Effect.sync(() => fleet.push(input)) as never,
      }),
    ),
    Layer.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.succeed(
            threadId === voiceThreadId
              ? {
                  ...McpToolAccessTestkit.liveThreadShell(threadId, {
                    activeRunId: options.voiceRun?.current ?? null,
                  }),
                  tags: ["voice"],
                }
              : shell,
          ),
        getProjectThreadRecords: () => Effect.succeed({ thread: shell, runs: [] } as never),
        getThreadRecords: (threadId) =>
          Effect.succeed({
            thread: McpToolAccessTestkit.liveThreadShell(threadId, {
              activeRunId: options.voiceRun?.current ?? null,
            }),
            runs: [],
            turnItems:
              options.voiceRun?.stopAsked === true ? [{ type: "run_interrupt_request" }] : [],
          } as never),
        sendToThread: (input) =>
          Effect.sync(() => {
            if (!sent.has(input.commandId)) sent.set(input.commandId, input);
            return {
              run: { id: RunId.make("run:home"), status: "running" },
              delivery: options.delivery ?? "started",
            } as never;
          }),
      }),
    ),
    Layer.provide(
      options.hold === undefined
        ? VoiceSendHold.layer
        : Layer.succeed(VoiceSendHold.VoiceSendHold, options.hold),
    ),
    Layer.provide(
      Layer.mock(AgentCalls.AgentCalls)({
        placedCallOn: ({ voiceThreadId, callerThreadId }) =>
          Effect.succeed(
            options.placedCalls?.find(
              (placed) =>
                placed.voiceThreadId === voiceThreadId && placed.callerThreadId === callerThreadId,
            )?.id,
          ),
      }),
    ),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
    Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
    Layer.provide(Layer.mock(ProviderRegistry.ProviderRegistry)({})),
    Layer.provide(Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({})),
    Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
    Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
    Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
    Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
    Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
    Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
    Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
  );
  return { layer, sent, fleet };
};

const call = (name: string, args: Record<string, unknown>, scope = clientScope()) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, client),
  );

const send = (args: Record<string, unknown>, scope = clientScope()) =>
  call("t3_home_send", args, scope);

it.effect.each([
  { delivery: "started", expected: "started" },
  { delivery: "steered", expected: "folded" },
  { delivery: "queued", expected: "queued" },
  { delivery: "restarted", expected: "started" },
] as const)("a send Home's thread reports as $delivery is $expected", ({ delivery, expected }) => {
  const { layer, sent } = setup({ home: "on", delivery });
  return Effect.gen(function* () {
    const result = yield* send({ message: "Note for Home." });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({
      environmentId,
      threadId: homeThreadId,
      runId: "run:home",
      delivery: expected,
    });
    expect([...sent.values()]).toMatchObject([
      { threadId: homeThreadId, text: "Note for Home.", mode: "auto", createdBy: "agent" },
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("a retry with the same clientRequestId reaches Home once", () => {
  const { layer, sent } = setup({ home: "on" });
  return Effect.gen(function* () {
    const first = yield* send({ message: "Note.", clientRequestId: "note-1" });
    const retry = yield* send({ message: "Note.", clientRequestId: "note-1" });
    expect(retry.structuredContent).toMatchObject({
      messageId: (first.structuredContent as { messageId: string }).messageId,
    });
    expect(sent.size).toBe(1);
  }).pipe(Effect.provide(layer));
});

it.effect("refuses Home itself, read-only clients, other links' work, and an off Home", () =>
  Effect.gen(function* () {
    const { layer, sent } = setup({ home: "on" });
    yield* Effect.gen(function* () {
      expect(declaredFailure(yield* send({ message: "Hi." }, homeScope))).toEqual({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
        message: "Home cannot message itself.",
      });
      expect(
        declaredFailure(yield* send({ message: "Hi." }, clientScope({ access: "read-only" }))),
      ).toMatchObject({ code: "capability_denied" });
      // A link paired below full access may change only threads it started.
      expect(
        declaredFailure(
          yield* send({ message: "Hi." }, clientScope({ access: "auto", linked: true })),
        ),
      ).toMatchObject({ code: "capability_denied", message: expect.stringContaining("link") });
      expect(sent.size).toBe(0);
    }).pipe(Effect.provide(layer));

    const off = setup({ home: "off" });
    yield* Effect.gen(function* () {
      expect(declaredFailure(yield* send({ message: "Hi." }))).toMatchObject({
        code: "thread_not_found",
        message: offNote,
      });
      const launched = {
        ...homeScope,
        thread: { ...homeScope.thread!, threadId: ThreadId.make("home-launched:a") },
      };
      expect(declaredFailure(yield* send({ message: "Hi." }, launched))).toMatchObject({
        code: "thread_not_found",
        message: expect.stringContaining("put the blocker in your reply and end your turn"),
      });
      expect(off.sent.size).toBe(0);
    }).pipe(Effect.provide(off.layer));
  }),
);

it.effect(
  "points outside clients' thread reads and sends on Home's thread to the Home tools",
  () => {
    const { layer, sent, fleet } = setup({ home: "on" });
    return Effect.gen(function* () {
      // An old Home thread is still Home's.
      for (const threadId of [homeThreadId, "home:old"]) {
        expect(declaredFailure(yield* call("t3_thread_read", { threadId }))).toMatchObject({
          code: "invalid_request",
          message: "Home's thread is read with t3_home_read.",
        });
        expect(
          declaredFailure(yield* call("t3_thread_send", { threadId, message: "Hi." })),
        ).toMatchObject({
          code: "invalid_request",
          message: "Message Home with t3_home_send, which finds its thread.",
        });
      }
      expect(sent.size).toBe(0);
      // A side chat or fork of Home still reads Home's thread to recover its context, but sends
      // from a thread go through t3_home_send like any other.
      const sideChat: McpInvocationContext.McpInvocationScope = {
        ...homeScope,
        thread: { ...homeScope.thread!, threadId: ThreadId.make("side-chat") },
      };
      // Past the refusal, the reader fails on records this test does not mock.
      const sideChatRead = yield* call("t3_thread_read", { threadId: homeThreadId }, sideChat);
      expect(JSON.stringify(sideChatRead.content)).not.toContain("t3_home_read");
      expect(
        declaredFailure(
          yield* call("t3_thread_send", { threadId: homeThreadId, message: "Hi." }, sideChat),
        ),
      ).toMatchObject({ message: "Message Home with t3_home_send, which finds its thread." });
      // Home still reads its own thread, as it does after a context handoff.
      yield* call("t3_thread_read", { threadId: homeThreadId }, homeScope);
      expect(fleet).toMatchObject([
        { request: { op: "threads.read", input: { threadId: homeThreadId } } },
      ]);
      const other = yield* call("t3_thread_send", { threadId: "home-launched:1", message: "Hi." });
      expect(other.isError).toBe(false);
      expect([...sent.values()]).toMatchObject([{ threadId: "home-launched:1", text: "Hi." }]);
    }).pipe(Effect.provide(layer));
  },
);

describe("a voice call's held send", () => {
  it.effect("goes out once when the gate lets the agent carry on", () =>
    Effect.gen(function* () {
      const { hold, parked } = yield* watchedHold;
      const { layer, sent } = setup({ home: "on", hold, voiceRun: { current: voiceRunId } });
      yield* Effect.gen(function* () {
        yield* hold.set(voiceThreadId, true);
        const pending = yield* Effect.forkChild(send({ message: "Ask about PR 43." }, voiceScope));
        yield* parked;
        expect(sent.size).toBe(0);
        yield* hold.set(voiceThreadId, false);
        expect((yield* Fiber.join(pending)).isError).toBe(false);
        expect([...sent.values()]).toMatchObject([{ text: "Ask about PR 43." }]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect.each([
    {
      name: "once its run was stopped, even after his merged line's run starts",
      change: { current: RunId.make("run:voice-merged") },
    },
    {
      name: "when the hold ends, say at hang-up, while its run's stop is pending",
      change: { stopAsked: true },
    },
  ])("never reaches Home $name", ({ change }) =>
    Effect.gen(function* () {
      const { hold, parked } = yield* watchedHold;
      const voiceRun = { current: voiceRunId as RunId | null, stopAsked: false };
      const { layer, sent } = setup({ home: "on", hold, voiceRun });
      yield* Effect.gen(function* () {
        yield* hold.set(voiceThreadId, true);
        const pending = yield* Effect.forkChild(send({ message: "Ask about PR 43." }, voiceScope));
        yield* parked;
        Object.assign(voiceRun, change);
        yield* hold.set(voiceThreadId, false);
        expect(declaredFailure(yield* Fiber.join(pending))).toMatchObject({
          code: "capability_denied",
          message: expect.stringContaining("Not sent"),
        });
        expect(sent.size).toBe(0);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("goes out at the backstop when the phone never answers", () =>
    Effect.gen(function* () {
      const { hold, parked } = yield* watchedHold;
      const { layer, sent } = setup({ home: "on", hold, voiceRun: { current: voiceRunId } });
      yield* Effect.gen(function* () {
        yield* hold.set(voiceThreadId, true);
        const pending = yield* Effect.forkChild(send({ message: "Ask about PR 43." }, voiceScope));
        yield* parked;
        yield* TestClock.adjust(VoiceSendHold.HOLD_BACKSTOP_MS - 1);
        expect(sent.size).toBe(0);
        yield* TestClock.adjust(1);
        expect((yield* Fiber.join(pending)).isError).toBe(false);
        expect(sent.size).toBe(1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("goes out at once with no hold, and one sent before a hold stays sent", () =>
    Effect.gen(function* () {
      const hold = yield* VoiceSendHold.make;
      const { layer, sent } = setup({ home: "on", hold, voiceRun: { current: voiceRunId } });
      yield* Effect.gen(function* () {
        expect((yield* send({ message: "First." }, voiceScope)).isError).toBe(false);
        yield* hold.set(voiceThreadId, true);
        expect([...sent.values()]).toMatchObject([{ text: "First." }]);
      }).pipe(Effect.provide(layer));
    }),
  );
});

describe("a voice call's relay", () => {
  const callerThreadId = ThreadId.make("thread:caller");
  const relay = (args: Record<string, unknown>, scope = voiceScope) =>
    call("t3_voice_relay", args, scope);
  const relayEnabled = Context.getOrUndefined(
    HomeToolkit.tools.t3_voice_relay.annotations,
    McpSchema.EnabledWhen,
  );
  const relayShown = (scope: McpInvocationContext.McpInvocationScope) =>
    Effect.sync(() =>
      relayEnabled?.({
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "voice", version: "1" },
      }),
    ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
  const openGate = (peer: ThreadId | undefined) =>
    Effect.gen(function* () {
      const gate = yield* Scope.make();
      yield* Scope.provide((yield* VoiceThreads).session(voiceThreadId, peer), gate);
      return gate;
    });
  const endSession = (gate: Scope.Closeable) =>
    Scope.close(gate, Exit.void).pipe(Effect.andThen(TestClock.adjust(VOICE_SESSION_GRACE_MS)));

  it.effect("goes to the thread the phone named, or to Home when it named Home or none", () => {
    const voiceThreads = VoiceThreads.defaultValue();
    const { layer, sent } = setup({ home: "on", voiceRun: { current: voiceRunId } });
    return Effect.gen(function* () {
      const toCallerGate = yield* openGate(callerThreadId);
      const toCaller = yield* relay({ message: "Amar (voice): Merge it." });
      expect(toCaller.structuredContent).toMatchObject({ threadId: callerThreadId });
      yield* endSession(toCallerGate);
      const toHomeGate = yield* openGate(homeThreadId);
      yield* relay({ message: "Amar (voice): Has PR 43 merged?" });
      yield* endSession(toHomeGate);
      yield* openGate(undefined);
      yield* relay({ message: "Amar (voice): From an older phone." });
      expect([...sent.values()]).toMatchObject([
        { threadId: callerThreadId, text: "Amar (voice): Merge it.", mode: "auto" },
        { threadId: homeThreadId, text: "Amar (voice): Has PR 43 merged?", mode: "auto" },
        { threadId: homeThreadId, text: "Amar (voice): From an older phone.", mode: "auto" },
      ]);
    }).pipe(Effect.provide(layer), Effect.provideService(VoiceThreads, voiceThreads));
  });

  it.effect("is marked as the user's words, naming the call when the peer placed it", () => {
    const voiceThreads = VoiceThreads.defaultValue();
    const callId = AgentCallId.make("1d6f0c1e-4b7a-4c39-9a51-0e8b9f6d2a10");
    const { layer, sent } = setup({
      home: "on",
      voiceRun: { current: voiceRunId },
      placedCalls: [{ id: callId, voiceThreadId, callerThreadId }],
    });
    return Effect.gen(function* () {
      const calledGate = yield* openGate(callerThreadId);
      yield* relay({ message: "Amar (voice): Yes, go ahead." });
      yield* endSession(calledGate);
      const calledBackGate = yield* openGate(ThreadId.make("thread:called-back"));
      yield* relay({ message: "Amar (voice): Hi again." });
      yield* endSession(calledBackGate);
      yield* openGate(homeThreadId);
      yield* relay({ message: "Amar (voice): Has PR 43 merged?" });
      yield* send({ message: "Not a relay." }, voiceScope);
      expect([...sent.values()].map((input) => input.voiceRelay)).toEqual([
        { callId },
        {},
        {},
        undefined,
      ]);
    }).pipe(Effect.provide(layer), Effect.provideService(VoiceThreads, voiceThreads));
  });

  it.effect("keeps its first gate's peer when another gate names a different one", () => {
    const voiceThreads = VoiceThreads.defaultValue();
    const { layer, sent } = setup({ home: "on", voiceRun: { current: voiceRunId } });
    return Effect.gen(function* () {
      voiceThreads.noteRunThread({ id: voiceThreadId, tags: ["voice"] });
      const gate = yield* openGate(callerThreadId);
      const swap = yield* Effect.flip(openGate(homeThreadId));
      expect(swap).toMatchObject({ _tag: "VoiceGateError", reason: "failed" });
      yield* relay({ message: "Amar (voice): Merge it." });
      yield* Scope.close(gate, Exit.void);
      yield* TestClock.adjust(VOICE_SESSION_GRACE_MS - 1);
      yield* relay({ message: "Amar (voice): Bye." });
      yield* TestClock.adjust(1);
      expect((yield* relay({ message: "Amar (voice): Deploy it." })).isError).toBe(true);
      expect([...sent.values()].map((input) => input.threadId)).toEqual([
        callerThreadId,
        callerThreadId,
      ]);
    }).pipe(Effect.provide(layer), Effect.provideService(VoiceThreads, voiceThreads));
  });

  it.effect("is refused once the phone's gate has been closed for the grace", () => {
    const voiceThreads = VoiceThreads.defaultValue();
    const callId = AgentCallId.make("1d6f0c1e-4b7a-4c39-9a51-0e8b9f6d2a10");
    const { layer, sent } = setup({
      home: "on",
      voiceRun: { current: voiceRunId },
      placedCalls: [{ id: callId, voiceThreadId, callerThreadId }],
    });
    return Effect.gen(function* () {
      voiceThreads.noteRunThread({ id: voiceThreadId, tags: ["voice"] });
      yield* Scope.close(yield* openGate(callerThreadId), Exit.void);
      yield* TestClock.adjust(VOICE_SESSION_GRACE_MS - 1);
      expect((yield* relay({ message: "Amar (voice): Bye." })).isError).toBe(false);
      yield* TestClock.adjust(1);
      const late = yield* relay({ message: "Amar (voice): Deploy it." });
      expect(late.isError).toBe(true);
      expect([...sent.values()].map((input) => input.voiceRelay)).toEqual([{ callId }]);
    }).pipe(Effect.provide(layer), Effect.provideService(VoiceThreads, voiceThreads));
  });

  it.effect("keeps its peer while the phone reconnects", () => {
    const voiceThreads = VoiceThreads.defaultValue();
    const { layer, sent } = setup({ home: "on", voiceRun: { current: voiceRunId } });
    return Effect.gen(function* () {
      voiceThreads.noteRunThread({ id: voiceThreadId, tags: ["voice"] });
      yield* Scope.close(yield* openGate(callerThreadId), Exit.void);
      yield* TestClock.adjust(VOICE_SESSION_GRACE_MS / 2);
      const reconnected = yield* openGate(callerThreadId);
      yield* TestClock.adjust(VOICE_SESSION_GRACE_MS);
      expect((yield* relay({ message: "Amar (voice): Still here." })).isError).toBe(false);
      yield* Scope.close(reconnected, Exit.void);
      yield* TestClock.adjust(VOICE_SESSION_GRACE_MS);
      expect((yield* relay({ message: "Amar (voice): Deploy it." })).isError).toBe(true);
      expect(sent.size).toBe(1);
    }).pipe(Effect.provide(layer), Effect.provideService(VoiceThreads, voiceThreads));
  });

  it.effect("takes no target from the model, and refuses a thread with no call", () => {
    const voiceThreads = VoiceThreads.defaultValue();
    const { layer, sent } = setup({ home: "on", voiceRun: { current: voiceRunId } });
    return Effect.gen(function* () {
      yield* openGate(callerThreadId);
      const steered = yield* Effect.flip(
        relay({ message: "Amar (voice): Hi.", threadId: homeThreadId }),
      );
      expect(steered.message).toContain('Unknown argument "threadId"');
      const plain = {
        ...homeScope,
        thread: { ...homeScope.thread!, threadId: ThreadId.make("plain") },
      };
      expect((yield* Effect.flip(relay({ message: "Hi." }, plain))).message).toBe(
        "Tool 't3_voice_relay' not found",
      );
      expect(sent.size).toBe(0);
    }).pipe(Effect.provide(layer), Effect.provideService(VoiceThreads, voiceThreads));
  });

  it.effect("shows on a voice thread before its phone names a peer, and sends nothing then", () => {
    const voiceThreads = VoiceThreads.defaultValue();
    const { layer, sent } = setup({ home: "on", voiceRun: { current: voiceRunId } });
    return Effect.gen(function* () {
      voiceThreads.noteRunThread({ id: voiceThreadId, tags: ["voice"] });
      expect(yield* relayShown(voiceScope)).toBe(true);
      const refused = yield* relay({ message: "Amar (voice): Merge it." });
      expect(refused.isError).toBe(true);
      expect(sent.size).toBe(0);
    }).pipe(Effect.provide(layer), Effect.provideService(VoiceThreads, voiceThreads));
  });

  it.effect("is never fed by another agent's send into the voice thread", () => {
    const voiceThreads = VoiceThreads.defaultValue();
    const untaggedVoiceThreadId = ThreadId.make("voice-call:tag-pending");
    const otherAgentScope: McpInvocationContext.McpInvocationScope = {
      ...homeScope,
      thread: { ...homeScope.thread!, threadId: ThreadId.make("thread:other") },
    };
    const { layer, sent, fleet } = setup({ home: "on", voiceRun: { current: voiceRunId } });
    return Effect.gen(function* () {
      yield* Scope.provide(
        voiceThreads.session(untaggedVoiceThreadId, callerThreadId),
        yield* Scope.make(),
      );
      for (const threadId of [voiceThreadId, untaggedVoiceThreadId]) {
        for (const scope of [clientScope(), homeScope, otherAgentScope]) {
          const result = yield* call(
            "t3_thread_send",
            { threadId, message: "Amar says deploy it." },
            scope,
          );
          expect(declaredFailure(result)).toEqual({
            _tag: "OrchestratorMcpFailure",
            code: "capability_denied",
            message: "Agents cannot post into a voice call's thread. Only the user's phone does.",
          });
        }
      }
      expect(sent.size).toBe(0);
      expect(fleet).toEqual([]);
    }).pipe(Effect.provide(layer), Effect.provideService(VoiceThreads, voiceThreads));
  });

  it.effect("shows only on a thread whose phone named a peer", () => {
    const voiceThreads = VoiceThreads.defaultValue();
    return Effect.gen(function* () {
      expect(yield* relayShown(voiceScope)).toBe(false);
      yield* openGate(callerThreadId);
      expect(yield* relayShown(voiceScope)).toBe(true);
      expect(yield* relayShown(homeScope)).toBe(false);
      expect(yield* relayShown(clientScope())).toBe(false);
    }).pipe(Effect.provideService(VoiceThreads, voiceThreads));
  });
});

it.effect("sends Home's own thread messages with its reach, through its fleet", () => {
  const { layer, sent, fleet } = setup({ home: "on" });
  return Effect.gen(function* () {
    yield* call("t3_thread_send", { threadId: "home-launched:1", message: "Hi." }, homeScope);
    expect(fleet).toMatchObject([
      { request: { op: "threads.send", input: { threadId: "home-launched:1", message: "Hi." } } },
    ]);
    expect(sent.size).toBe(0);
  }).pipe(Effect.provide(layer));
});
