import { expect, it } from "@effect/vitest";
import { AgentCallId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type CallUserInput } from "@t3tools/contracts/agentCall";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as AgentCalls from "../../../agentCall/AgentCalls.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const environmentId = EnvironmentId.make("hub");
const callerThreadId = ThreadId.make("thread-1");
const callId = AgentCallId.make("4f1c3a52-1d0e-4a8b-9a51-3c2d7e6f8a90");

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "call", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "call", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const outsideClient: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "client:claude-ai",
  thread: undefined,
  client: { sessionId: "claude-ai", label: "claude.ai", access: "full-access" },
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};

const delegatedChild: McpInvocationContext.McpInvocationScope = {
  ...outsideClient,
  client: undefined,
  thread: {
    threadId: callerThreadId,
    providerSessionId: "child-session",
    providerInstanceId: McpToolAccessTestkit.liveThreadShell(callerThreadId).providerInstanceId,
    subagent: true,
  },
};

const setup = () => {
  const placed: Array<CallUserInput & { readonly callerThreadId: ThreadId }> = [];
  const layer = McpHttpServer.layerCallToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(
      Layer.mock(AgentCalls.AgentCalls)({
        place: (input) =>
          Effect.sync(() => {
            placed.push(input);
            return { status: "ringing", callId } as const;
          }),
      }),
    ),
    Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
  );
  return { layer, placed };
};

const callUser = (scope: McpInvocationContext.McpInvocationScope) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) =>
      server.callTool({
        name: "call_user",
        arguments: { reason: "The deploy needs your OK", opener: "Hi Amar." },
      }),
    ),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, client),
  );

it.effect("an agent in a thread, even a delegated child, calls as its own thread", () => {
  const { layer, placed } = setup();
  return Effect.gen(function* () {
    const result = yield* callUser(delegatedChild);
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({ status: "ringing", callId });
    expect(placed).toEqual([
      { reason: "The deploy needs your OK", opener: "Hi Amar.", callerThreadId },
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect(
  "an MCP client from outside a thread cannot call, since no thread gets the outcome",
  () => {
    const { layer, placed } = setup();
    return Effect.gen(function* () {
      const refused = yield* Effect.flip(callUser(outsideClient));
      expect(refused.message).toContain("call_user' not found");
      expect(placed).toEqual([]);
    }).pipe(Effect.provide(layer));
  },
);
