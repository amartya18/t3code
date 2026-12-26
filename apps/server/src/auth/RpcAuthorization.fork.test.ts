import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { expect, it } from "vite-plus/test";

import { requiredScopeForRpcMethod } from "./RpcAuthorization.ts";

it("takes thread-operating access to be called by agents or to answer or end a call", () => {
  for (const method of [
    WS_METHODS.notificationsRegisterVoipToken,
    WS_METHODS.notificationsClearVoipToken,
    WS_METHODS.agentCallAnswer,
    WS_METHODS.agentCallReport,
  ]) {
    expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
  }
  expect(requiredScopeForRpcMethod(WS_METHODS.agentCallWatch)).toBe(AuthOrchestrationReadScope);
});
