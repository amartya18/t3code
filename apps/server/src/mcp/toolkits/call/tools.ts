import { CallUserInput, CallUserResult, OrchestratorMcpFailure } from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";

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
      "Ring Amar's iPhone now, as a phone call. If he answers, he hears your `reason` and `opener` read aloud, then talks it through with a voice agent that can message this thread. It interrupts whatever he is doing, so call only when something needs his voice now, such as a decision you are blocked on. Otherwise write in this thread. Returns at once: `ringing` (with callId), `busy`, `not_allowed` or `failed`. How the call ended (answered, declined, missed, silenced) arrives later as a message in this thread; don't wait or poll for it.",
    parameters: CallUserInput,
    success: CallUserResult,
  })
    .annotate(Tool.Title, "Call Amar")
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
