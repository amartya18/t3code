import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type FleetInvokeInput,
  type Project,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as FleetService from "../home/FleetService.ts";
import * as HomeFolder from "../home/HomeFolder.ts";
import { HomeLayer } from "../home/HomeLayer.ts";
import * as HomeService from "../home/HomeService.ts";
import * as DefaultWorkspaceStrategy from "../orchestration-v2/DefaultWorkspaceStrategy.ts";
import * as ThreadImportService from "../orchestration-v2/ThreadImportService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as HandoffTestkit from "../peer/handoff/ThreadHandoff.testkit.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";

const _homeLayerProvidesEveryServiceToolsReadOptionally: Layer.Layer<
  HomeService.HomeService | FleetService.FleetService | HomeFolder.HomeFolder,
  unknown,
  unknown
> = HomeLayer;

const homeThreadId = ThreadId.make("thread:home");
const workerThreadId = ThreadId.make("thread:worker");
const projectId = ProjectId.make("project:repo");
const homeProjectId = ProjectId.make("project:home");

const setup = () => {
  const fleetCalls: Array<FleetInvokeInput> = [];
  const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];

  const layerHome = Layer.mergeAll(
    Layer.mock(HomeService.HomeService)({
      isHome: (threadId) => Effect.succeed(threadId === homeThreadId),
    }),
    Layer.mock(FleetService.FleetService)({
      execute: (call) =>
        Effect.sync(() => {
          fleetCalls.push(call);
          return { projects: [], nextCursor: null };
        }),
    }),
    Layer.mock(HomeFolder.HomeFolder)({
      root: "/home",
      contains: (candidate) => candidate === "/home" || candidate.startsWith("/home/"),
    }),
  );

  const layerRuntime = Layer.mergeAll(
    ServerSettings.layerTest({ defaultThreadEnvMode: "worktree" }),
    Layer.mock(ThreadImportService.ThreadImportService)({}),
    HandoffTestkit.layerUnused,
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
      getThreadRecords: (threadId) =>
        Effect.succeed({ thread: { ...liveThreadShell(threadId), customMode: null } } as never),
      listProjectThreads: () => Effect.succeed([{ id: workerThreadId }] as never),
    }),
    Layer.mock(ProjectService.ProjectService)({
      getById: (id) =>
        Effect.succeed(
          id === projectId || id === homeProjectId
            ? Option.some({
                id,
                workspaceRoot: id === homeProjectId ? "/home" : "/repo",
                defaultModelSelection: null,
              } as unknown as Project)
            : Option.none(),
        ),
      workspaceScanDirectory: Effect.succeed,
    }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({
      isNonGitProject: () => Effect.succeed(false),
      launch: (launch) =>
        Effect.sync(() => {
          launched.push(launch);
          return {
            threadId: launch.threadId,
            projection: {
              thread: {
                id: launch.threadId,
                projectId: launch.projectId,
                title: launch.title,
                modelSelection: launch.modelSelection,
                customMode: null,
              },
              runs: [],
            },
            resumed: false,
          } as unknown as ThreadLaunch.ThreadLaunchResult;
        }),
    }),
    Layer.mock(GitWorkflow.GitWorkflowService)({
      hasCommit: ({ refName }) => Effect.succeed(refName === "refs/remotes/origin/main"),
      resolvePrimaryRemoteName: () => Effect.succeed("origin"),
      resolveDefaultBranchName: () => Effect.succeed("main"),
    }),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: () => Effect.succeed(false),
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
    Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
    Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({}),
    Layer.mock(GitVcsDriver.GitVcsDriver)({}),
    DocumentText.layer,
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-optional-services-" }),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

  const layer = McpHttpServer.layerProjectRegistration.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(
      layerHome.pipe(
        Layer.provideMerge(
          DefaultWorkspaceStrategy.layer.pipe(Layer.provide(T3ProjectFileLoader.layer)),
        ),
      ),
    ),
    Layer.provide(layerRuntime),
  );
  return { fleetCalls, launched, layer };
};

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "optional-services-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "optional-services-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const missingFromCallingFiber = <I, S>(service: Context.Key<I, S>) =>
  Effect.serviceOption(service).pipe(Effect.map(Option.isNone));

const callAs = (threadId: ThreadId, name: string, args: Record<string, unknown>) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment:local"),
      requestNamespace: `thread:${threadId}`,
      thread: {
        threadId,
        providerSessionId: `session:${threadId}`,
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    }),
    Effect.provideService(McpSchema.McpServerClient, client),
  );

it.effect(
  "tools wired as server.ts wires them see Home, Fleet, Home's folder and the launch default",
  () => {
    const { fleetCalls, launched, layer } = setup();
    return Effect.gen(function* () {
      expect(yield* missingFromCallingFiber(HomeService.HomeService)).toBe(true);
      expect(
        yield* missingFromCallingFiber(DefaultWorkspaceStrategy.DefaultWorkspaceStrategy),
      ).toBe(true);

      const homeList = yield* callAs(homeThreadId, "t3_project_list", {});
      expect(homeList.isError).toBe(false);
      expect(fleetCalls).toEqual([
        {
          actor: { environmentId: "environment:local", threadId: homeThreadId },
          request: { op: "projects.list", input: {} },
        },
      ]);

      const intoHomeFolder = yield* callAs(homeThreadId, "t3_thread_launch", {
        title: "Inside Home",
        projectId: homeProjectId,
      });
      expect(intoHomeFolder.isError).toBe(true);
      expect(JSON.stringify(intoHomeFolder.content)).toContain(
        "Threads never launch in Home's folder.",
      );

      const workerLaunch = yield* callAs(workerThreadId, "t3_thread_launch", {
        title: "Fix",
        projectId,
      });
      expect(workerLaunch.isError).toBe(false);
      expect(fleetCalls).toHaveLength(1);
      expect(launched.map((launch) => launch.workspaceStrategy)).toEqual([
        { type: "worktree", baseRef: "origin/main", startFromOrigin: true },
      ]);
    }).pipe(Effect.provide(layer));
  },
);
