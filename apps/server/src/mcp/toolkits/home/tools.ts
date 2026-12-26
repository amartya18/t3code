import {
  HomeSendInput,
  OrchestratorSendInput,
  HomeSendResult,
  HomeReadInput,
  HomeReadResult,
  HomeSearchInput,
  HomeSearchResult,
  HomeThreadReadInput,
  HomeThreadReadResult,
  MainNotifyInput,
  MainNotifyResult,
} from "@t3tools/contracts/home";
import { HomeWatch } from "@t3tools/contracts/homeSettings";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as AgentCalls from "../../../agentCall/AgentCalls.ts";
import * as HomeService from "../../../home/HomeService.ts";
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
    "Home only. Choose which threads in this environment wake Home. watch/unwatch one thread (threadId), or watch_all/unwatch_all for every thread here. Threads Home launches here are always watched, settled or not. A watch ends when its thread is archived. For a thread in a linked environment, use t3_thread_wait. Returns what Home now watches.",
  parameters: Schema.Struct({
    action: Schema.Literals(["watch", "unwatch", "watch_all", "unwatch_all"]),
    threadId: Schema.optional(ThreadId),
  }),
  success: Schema.Struct({ watchAll: Schema.Boolean, watches: Schema.Array(HomeWatch) }),
})
  .annotate(Tool.Destructive, false)
  .annotate(
    McpSchema.EnabledWhen,
    () => McpInvocationContext.hiddenFromOutsideClients() && McpInvocationContext.hiddenFromMain(),
  );

const HomeReadTool = Tool.make("t3_home_read", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ...homeRoutingDependencies,
  ],
  description:
    "Read Home, the user's coordinator agent: whether it is on, its newest messages whole (default 5; older: `beforePosition=earlierPosition`), and the threads it started or handed off with delegate_task, as 300-character previews unless `fullChildren: true`. Read-only; it never starts a turn. To message Home, use t3_home_send. Threads it started in linked environments with t3_thread_launch are not tracked.",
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
    "Message Home, the user's coordinator agent that starts and tracks work across their projects. Finds Home's thread for you. If Home is idle, the message starts a turn. If Home is working, it joins that turn at Home's next tool call, without cutting off its reply or its planned tool calls. Read the reply with t3_home_read. A thread Home launched reaches Home's Orchestrator instead while one runs, and it answers by messaging that thread.",
  parameters: HomeSendInput,
  success: HomeSendResult,
})
  .annotate(Tool.Title, "Message Home")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, true);

const MainNotifyTool = Tool.make("t3_main_notify", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ...homeRoutingDependencies,
  ],
  description:
    'Orchestrator only. Hand Main, the Home chat the user talks in, an ask (a thread is waiting on the user), a failure, or a result the user asked for; each wakes Main. `kind: "log"` writes to Main\'s quiet log without waking it. An ask with a requestId, or an exact repeat of a result, reaches Main once; `delivered: false` means Main already has it.',
  parameters: MainNotifyInput,
  success: MainNotifyResult,
})
  .annotate(Tool.Title, "Notify Main")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.homeOrchestratorOnly);

const OrchestratorSendTool = Tool.make("t3_orchestrator_send", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    OrchestratorMcpService.OrchestratorMcpService,
    ...homeRoutingDependencies,
  ],
  description:
    "Home only, while an Orchestrator runs behind it. Pass work to the Orchestrator. If it is idle, the message starts a turn. If it is working, it joins that turn at its next tool call. Doesn't wait for a reply.",
  parameters: OrchestratorSendInput,
  success: HomeSendResult,
})
  .annotate(Tool.Title, "Message the Orchestrator")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.mainOfOrchestratorOnly);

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

const HomeThreadReadTool = Tool.make("t3_home_thread_read", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HomeService.HomeService,
  ],
  description:
    "Read messages in Home's thread or one Home started. Returns the newest page oldest to newest (default 10, max 20; older: `beforePosition=earlierPosition`), each message whole up to 20,000 characters. Read-only; it never starts a turn.",
  parameters: HomeThreadReadInput,
  success: HomeThreadReadResult,
})
  .annotate(Tool.Title, "Read one of Home's threads")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, shownOnVoiceCalls);

const HomeSearchTool = Tool.make("t3_home_search", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HomeService.HomeService,
  ],
  description:
    "Search Home's thread and the threads it started by keyword. Returns matching messages ranked by matched query words, newest first among equals, each with its position in its thread and whole up to 4,000 characters. A longer one is cut and marked truncated: true, and is not an answer. For when something first happened, pass `oldest: true` and `limit` 10, then compare dates. To read on from a hit, such as the reply after it, call `t3_home_thread_read` with its threadId and `afterPosition` just below its position. Read-only; it never starts a turn.",
  parameters: HomeSearchInput,
  success: HomeSearchResult,
})
  .annotate(Tool.Title, "Search Home")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, shownOnVoiceCalls);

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
  description:
    "Message the agent this voice call is with: Home, or the agent that called. If it is idle, the message starts a turn. If it is working, it joins that turn at its next tool call, without cutting off its reply or its planned tool calls.",
  parameters: HomeSendInput,
  success: HomeSendResult,
})
  .annotate(Tool.Title, "Relay to the call's agent")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, shownOnVoiceCalls);

export const HomeToolkit = Toolkit.make(
  ThreadWatchTool,
  HomeReadTool,
  HomeSendTool,
  HomeThreadReadTool,
  HomeSearchTool,
  VoiceRelayTool,
  MainNotifyTool,
  OrchestratorSendTool,
);
