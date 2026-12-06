import * as Effect from "effect/Effect";

import * as AgentCalls from "../../../agentCall/AgentCalls.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { CallToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(CallToolkit, {
  call_user: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const calls = yield* AgentCalls.AgentCalls;
      const callerThreadId = (yield* McpInvocationContext.requireThreadScope(scope, "call_user"))
        .thread.threadId;
      return yield* calls.place({ ...input, callerThreadId }).pipe(
        Effect.catchTags({
          AgentCallStoreError: (error) =>
            Effect.succeed({ status: "failed" as const, message: error.message }),
        }),
      );
    }),
  ),
});
