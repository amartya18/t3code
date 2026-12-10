import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type AgentCallId,
  CommandId,
  EnvironmentId,
  HomeUnavailableError,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/ai";

import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as FleetService from "../home/FleetService.ts";
import * as HomeService from "../home/HomeService.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { ClaudeProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { omitIdleSubagentShells } from "../orchestration-v2/ShellStream.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as HandoffTestkit from "../peer/handoff/ThreadHandoff.testkit.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DirectApnsClient from "../relay/DirectApnsClient.ts";
import * as DirectApnsDevices from "../relay/DirectApnsDevices.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VoiceSendHold from "../voice/VoiceSendHold.ts";
import { VoiceSessions } from "../voice/VoiceSessions.ts";
import * as AgentCalls from "./AgentCalls.ts";

const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claudeAgent");
const modelSelection = { instanceId, model: "claude-test" };
const environmentId = EnvironmentId.make("laptop13");
const projectId = ProjectId.make("project:idle-delegate-call");

type StartedTurn = {
  readonly turn: ProviderAdapter.ProviderAdapterV2TurnInput;
  readonly events: Queue.Queue<ProviderAdapter.ProviderAdapterV2Event>;
};

/** A provider whose turns run until the test ends them. */
const makeAdapter = (cwd: string, turns: Array<StartedTurn>) => {
  const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: modelSelection.model,
            capabilities: ClaudeProviderCapabilitiesV2,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: `native:${threadId}`, strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (turn) =>
            Effect.gen(function* () {
              turns.push({ turn, events });
              yield* Queue.offer(events, {
                type: "provider_turn.updated",
                driver,
                providerTurn: {
                  id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                  providerThreadId: turn.providerThread.id,
                  nodeId: turn.rootNodeId,
                  runAttemptId: turn.attemptId,
                  nativeTurnRef: null,
                  ordinal: turn.providerTurnOrdinal,
                  status: "running",
                  startedAt: now,
                  completedAt: null,
                },
              });
            }),
          steerTurn: () => Effect.die("unused"),
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.die("unused"),
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };
  return adapter;
};

const makeLayer = (adapter: ProviderAdapter.ProviderAdapterV2["Service"]) => {
  const layerAdapters = ProviderAdapterRegistry.layerSingle(adapter);
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "idle-delegate-call" },
    layerAdapters,
    { runEffectWorker: false },
  );
  const layerOrchestration = Layer.merge(
    layerOrchestrator,
    ThreadManagementService.layer.pipe(
      Layer.provide(layerOrchestrator),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
    ),
  );
  const layerCalls = AgentCalls.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(DirectApnsClient.DirectApnsClient)({
          isConfigured: Effect.succeed(true),
          send: () => Effect.succeed({ outcome: "sent" } as const),
        }),
        Layer.mock(DirectApnsDevices.DirectApnsDevices)({
          list: Effect.succeed([
            {
              deviceId: "iphone",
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
              voipToken: "cd".repeat(32),
            },
          ]),
        }),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-idle-delegate-call-" }),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(environmentId),
        }),
      ),
    ),
  );
  return Layer.mergeAll(McpHttpServer.layerCallToolkit, McpHttpServer.layerHomeToolkit).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(layerCalls),
    Layer.provideMerge(VoiceSendHold.layer),
    Layer.provideMerge(layerOrchestration),
    Layer.provide(
      Layer.mergeAll(
        layerAdapters,
        Layer.mock(HomeService.HomeService)({
          isHome: () => Effect.succeed(false),
          liveThreadId: Effect.fail(new HomeUnavailableError({ message: "Home is off." })),
        }),
        Layer.mock(FleetService.FleetService)({}),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(GitVcsDriver.GitVcsDriver)({}),
        Layer.mock(PeerForwarding.PeerForwarding)({}),
        Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
        Layer.mock(PeerLinks.PeerLinks)({}),
        HandoffTestkit.layerUnused,
        ServerSettings.layerTest(),
        NodeServices.layer,
        NodeCrypto.layer,
      ),
    ),
  );
};

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "agent", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "agent", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const scopeOf = (
  threadId: ThreadId,
  subagent = false,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `provider-session:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider-session:${threadId}`,
    providerInstanceId: instanceId,
    ...(subagent ? { subagent: true } : {}),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const callTool = (
  name: string,
  args: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope,
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );

// The phone's thread list leaves an idle delegated child out, so the call must reach it by id alone.
it.effect(
  "an idle delegated child that called the user is answered, relayed to and connected",
  () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("idle-delegate-call");
      const turns: Array<StartedTurn> = [];
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const calls = yield* AgentCalls.AgentCalls;
        const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(predicate),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
        const turnRunning = () =>
          watch(
            (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
          );
        const startThread = Effect.fn(function* (threadId: ThreadId, title: string) {
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`create:${threadId}`),
            threadId,
            projectId,
            title,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const running = yield* turnRunning();
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`start:${threadId}`),
            threadId,
            messageId: MessageId.make(`message:start:${threadId}`),
            text: title,
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(running);
        });

        const parentThreadId = ThreadId.make("thread:idle-delegate-parent");
        yield* startThread(parentThreadId, "Ship the release");
        const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
        const childRunning = yield* turnRunning();
        yield* orchestrator.dispatch({
          type: "delegated_task.request",
          commandId: CommandId.make("delegate"),
          parentThreadId,
          parentRunId: parentRun.id,
          parentNodeId: parentRun.rootNodeId!,
          task: "Check the deploy",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          completionWake: "always",
          createdBy: "agent",
          creationSource: "mcp",
        });
        yield* worker.drain();
        yield* Fiber.join(childRunning);
        const childThreadId = (yield* orchestrator.getThreadProjection(parentThreadId))
          .subagents[0]!.childThreadId!;

        const placed = yield* callTool(
          "call_user",
          { reason: "The deploy failed", opener: "Hi." },
          scopeOf(childThreadId, true),
        );
        expect(placed.structuredContent).toMatchObject({ status: "ringing" });
        const callId = (placed.structuredContent as { readonly callId: AgentCallId }).callId;

        const child = turns.find((entry) => entry.turn.threadId === childThreadId)!;
        const childTurn = (yield* orchestrator.getThreadProjection(childThreadId))
          .providerTurns[0]!;
        const childDone = yield* watch(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === child.turn.runId &&
            event.payload.status === "completed",
        );
        const now = yield* DateTime.now;
        yield* Queue.offerAll(child.events, [
          {
            type: "provider_turn.updated",
            driver,
            providerTurn: { ...childTurn, status: "completed", completedAt: now },
          },
          {
            type: "turn.terminal",
            driver,
            providerThreadId: childTurn.providerThreadId,
            providerTurnId: childTurn.id,
            runOrdinal: child.turn.runOrdinal,
            status: "completed",
            failure: null,
            threadDisposition: "reusable",
          },
        ]);
        yield* Fiber.join(childDone);
        yield* worker.drain();

        const shells = yield* Effect.forEach([parentThreadId, childThreadId], (id) =>
          threads.getThreadShell(id).pipe(Effect.map((shell) => shell!)),
        );
        expect(omitIdleSubagentShells(shells).map((shell) => shell.id)).toEqual([parentThreadId]);

        expect(yield* calls.answer({ callId, deviceId: "iphone" })).toMatchObject({
          kind: "ok",
          callerThreadId: childThreadId,
          callerName: "Check the deploy",
        });

        const voiceThreadId = ThreadId.make("thread:voice-call");
        yield* startThread(voiceThreadId, "Voice call");
        yield* (yield* VoiceSessions).hold(voiceThreadId, childThreadId);
        yield* calls.voiceSession;
        yield* calls.report({ callId, deviceId: "iphone", event: "connected", voiceThreadId });
        expect(Option.getOrThrow(yield* Stream.runHead(calls.watch(callId)))).toEqual({
          state: "connected",
        });

        const childWoken = yield* turnRunning();
        const relayed = yield* callTool(
          "t3_voice_relay",
          { message: "Amar (voice): Roll it back." },
          scopeOf(voiceThreadId),
        );
        expect(relayed.isError).not.toBe(true);
        expect(relayed.structuredContent).toMatchObject({
          threadId: childThreadId,
          delivery: "started",
        });
        yield* worker.drain();
        yield* Fiber.join(childWoken);
        const childAfter = yield* orchestrator.getThreadProjection(childThreadId);
        expect(
          childAfter.messages.filter((message) => message.role === "user").at(-1),
        ).toMatchObject({ text: "Amar (voice): Roll it back." });
        expect(turns.filter((entry) => entry.turn.threadId === childThreadId)).toHaveLength(2);
      }).pipe(
        Effect.scoped,
        Effect.provide(makeLayer(makeAdapter(cwd, turns))),
        Effect.provideService(VoiceSessions, VoiceSessions.defaultValue()),
      );
    }),
);
