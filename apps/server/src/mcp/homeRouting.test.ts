import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type FleetInvokeInput } from "@t3tools/contracts/home";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as FleetService from "../home/FleetService.ts";
import * as HomeService from "../home/HomeService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { routeHome } from "./homeRouting.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import { HomeHandlersLive } from "./toolkits/home/handlers.ts";

const hub = EnvironmentId.make("hub");
const callerId = ThreadId.make("caller");
const target = ThreadId.make("target");
const result = { requestIds: [] };

const liveCaller = {
  id: callerId,
  deletedAt: null,
  archivedAt: null,
  activeRunId: "run",
  providerInstanceId: ProviderInstanceId.make("codex"),
  runtimeMode: "full-access",
  interactionMode: "default",
};

const setup = (isHome: boolean, caller: Partial<typeof liveCaller> = {}) => {
  const local: Array<FleetInvokeInput> = [];
  const layer = Layer.mergeAll(
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: hub,
      requestNamespace: "session",
      thread: {
        threadId: callerId,
        providerSessionId: "session",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: () =>
        Effect.succeed({ ...liveCaller, ...caller } as unknown as OrchestrationV2ThreadShell),
    }),
    Layer.mock(HomeService.HomeService)({ isHome: () => Effect.succeed(isHome) }),
    Layer.mock(FleetService.FleetService)({
      execute: (input) => {
        local.push(input);
        return Effect.succeed(result);
      },
    }),
  );
  return { layer, local };
};

it.effect("leaves other threads to their own handlers", () => {
  const { layer, local } = setup(false);
  return Effect.gen(function* () {
    expect(Option.isNone(yield* routeHome("requests.list", { threadId: target }))).toBe(true);
    expect(local).toHaveLength(0);
  }).pipe(Effect.provide(layer));
});

it.effect("runs Home's calls here as Home", () => {
  const { layer, local } = setup(true);
  return Effect.gen(function* () {
    yield* routeHome("requests.list", { threadId: target });
    expect(local).toEqual([
      {
        actor: { environmentId: hub, threadId: callerId },
        request: { op: "requests.list", input: { threadId: target } },
      },
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("lets Home read but not change anything outside full-access/default mode", () => {
  const { layer, local } = setup(true, { interactionMode: "plan" });
  return Effect.gen(function* () {
    yield* routeHome("requests.list", { threadId: target });
    const error = yield* routeHome("threads.send", {
      threadId: target,
      message: "Ship it.",
    }).pipe(Effect.flip);
    expect(error.code).toBe("capability_denied");
    expect(local).toHaveLength(1);
  }).pipe(Effect.provide(layer));
});

it("registers Home MCP handlers as an McpToolAccess layer", () => {
  expect(() => McpToolAccess.HandlersLayer.layer(HomeHandlersLive)).not.toThrow();
});

it("loads ProjectToolkit without a homeRouting init cycle", async () => {
  const { ProjectToolkit } = await import("./toolkits/project/tools.ts");
  expect(ProjectToolkit).toBeDefined();
});
