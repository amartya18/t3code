import {
  HomeSendInput,
  MainNotifyInput,
  HOME_ORCHESTRATOR_PREFIX,
  HOME_THREAD_ID_PREFIX,
  HomeSendResult,
  HomeReadInput,
  HomeReadResult,
  HomeWatch,
  OrchestratorMcpFailure,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as AgentCalls from "../../../agentCall/AgentCalls.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { VoiceThreads } from "../../../orchestration-v2/VoiceThreads.ts";
import { VoiceSessions } from "../../../voice/VoiceSessions.ts";
import { homeRoutingDependencies } from "../../homeRouting.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";

const ThreadWatchTool = Tool.make("t3_thread_watch", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ...homeRoutingDependencies,
  ],
  description:
    "Orchestrator only. Watch local threads until archived. Launched threads are always watched. For linked threads use t3_thread_wait.",
  parameters: Schema.Struct({
    action: Schema.Literals(["watch", "unwatch", "watch_all", "unwatch_all"]),
    threadId: Schema.optional(ThreadId),
  }),
  success: Schema.Struct({ watchAll: Schema.Boolean, watches: Schema.Array(HomeWatch) }),
})
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const HomeReadTool = Tool.make("t3_home_read", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ...homeRoutingDependencies,
  ],
  description:
    "Read Home's messages and local jobs without waking it. Page back with beforePosition=earlierPosition. Use fullChildren for whole replies.",
  parameters: HomeReadInput,
  success: HomeReadResult,
})
  .annotate(Tool.Title, "Read Home")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const HomeSendTool = Tool.make("t3_home_send", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    OrchestratorMcpService.OrchestratorMcpService,
    ...homeRoutingDependencies,
  ],
  description:
    "Message Home across projects. Starts a turn or joins its current one without interrupting. Read replies with t3_home_read.",
  parameters: HomeSendInput,
  success: HomeSendResult,
})
  .annotate(Tool.Title, "Message Home")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, true);

const inHomeRole = (prefix: string) => () => {
  const fiber = Fiber.getCurrent();
  if (!fiber) return false;
  const scope = Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  return scope?.thread?.threadId.startsWith(prefix) === true;
};

const OrchestratorSendTool = Tool.make("t3_orchestrator_send", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    OrchestratorMcpService.OrchestratorMcpService,
    ...homeRoutingDependencies,
  ],
  description: "Main only. Relay work to the Orchestrator without waiting.",
  parameters: HomeSendInput,
  success: HomeSendResult,
}).annotate(McpSchema.EnabledWhen, inHomeRole(HOME_THREAD_ID_PREFIX));

const MainNotifyTool = Tool.make("t3_main_notify", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ...homeRoutingDependencies,
  ],
  description:
    "Orchestrator only. Hand Main an ask or requested result. Use requestId for pending asks, verbatim message for prose, both and sourceEnvironmentId for linked asks.",
  parameters: MainNotifyInput,
  success: Schema.Struct({ delivered: Schema.Boolean }),
}).annotate(McpSchema.EnabledWhen, inHomeRole(HOME_ORCHESTRATOR_PREFIX));

const shownOnVoiceCalls = (): boolean => {
  const fiber = Fiber.getCurrent();
  if (fiber === undefined) return false;
  const scope = Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  const threadId = scope?.thread?.threadId;
  if (threadId === undefined) return false;
  return (
    Context.get(fiber.context, VoiceThreads).has(threadId) ||
    Context.get(fiber.context, VoiceSessions).peerOf(threadId) !== undefined
  );
};

const VoiceRelayTool = Tool.make("t3_voice_relay", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    AgentCalls.AgentCalls,
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    OrchestratorMcpService.OrchestratorMcpService,
    ...homeRoutingDependencies,
  ],
  description: "Relay the user's words to the call's agent without interrupting its turn.",
  parameters: HomeSendInput,
  success: HomeSendResult,
})
  .annotate(Tool.Title, "Relay to the call's agent")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, shownOnVoiceCalls);

export const HomeToolkit = Toolkit.make(
  ThreadWatchTool,
  OrchestratorSendTool,
  MainNotifyTool,
  HomeReadTool,
  HomeSendTool,
  VoiceRelayTool,
);
