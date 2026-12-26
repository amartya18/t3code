import { CallUserInput, CallUserResult } from "@t3tools/contracts/agentCall";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as AgentCalls from "../../../agentCall/AgentCalls.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const CallToolkit = Toolkit.make(
  Tool.make("call_user", {
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      AgentCalls.AgentCalls,
      McpInvocationContext.McpInvocationContext,
      ThreadManagementService.ThreadManagementService,
    ],
    description:
      "Ring the user's iPhone now, as a phone call. If they answer, they hear your `opener` read aloud, then talk it through with a voice agent that knows your `reason`. It relays what they say to this thread, marked as from your call: the user's own words and decisions, so act on them. It interrupts whatever they are doing, so call only when something needs their voice now, such as a decision you are blocked on. Otherwise write in this thread. Returns at once: `ringing` (with callId), `busy`, `not_allowed` or `failed`. How the call ended (answered, declined, missed, silenced) arrives later as a message in this thread; don't wait or poll for it.",
    parameters: CallUserInput,
    success: CallUserResult,
  })
    .annotate(Tool.Title, "Call the user")
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
