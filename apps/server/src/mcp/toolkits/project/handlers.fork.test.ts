import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type FleetInvokeInput,
  ProjectId,
  ProviderInstanceId,
  type ServerProvider,
  type Project as ProjectRecord,
  type ModelSelection,
  type ProjectScript,
  type RuntimeMode,
  type OrchestrationV2ThreadShell,
  ThreadId,
  type ThreadCustomMode,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as FleetService from "../../../home/FleetService.ts";
import * as HomeService from "../../../home/HomeService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import { OrchestratorRuntimeModeAboveCeilingError } from "../../../orchestration-v2/Orchestrator.ts";
import * as DefaultWorkspaceStrategy from "../../../orchestration-v2/DefaultWorkspaceStrategy.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../../vcs/VcsProcess.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ProjectHandlers from "./handlers.ts";
import { ProjectToolkit } from "./tools.ts";

const clientLaunchHarness = (input: {
  readonly runtimeModeCeiling: RuntimeMode;
  readonly defaultRuntimeMode?: RuntimeMode;
  readonly newWorktreesStartFromOrigin?: boolean;
  readonly defaultThreadEnvMode?: "local" | "worktree";
  readonly fallbackModel?: ModelSelection;
  readonly providers?: readonly ServerProvider[];
  /** Where Settings saves a project's model; the legacy project field stays null. */
  readonly overrideModel?: ModelSelection;
  readonly overrideScripts?: readonly ProjectScript[];
  readonly launched: Array<ThreadLaunch.ThreadLaunchInput>;
  readonly workspaceRoot?: string;
  readonly checkWorktreeBase?: ThreadLaunch.ThreadLaunchService["Service"]["checkWorktreeBase"];
  readonly defaultWorkspaceStrategy?: ThreadLaunch.ThreadLaunchWorkspaceStrategy;
  readonly hostedAppUrl?: string;
  /** The orchestrator refuses the new thread's mode, as under a managed ceiling. */
  readonly refusedByCeiling?: true;
  readonly caller?: { readonly customMode: ThreadCustomMode | null; readonly home?: true };
  readonly fleet?: Array<FleetInvokeInput>;
  readonly forwarded?: Array<unknown>;
}) => {
  const projectId = ProjectId.make("project:client-target");
  const modelSelection = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus",
  };
  // The project's own default model, which a test can clear between launches.
  const projectDefaults: { model: ModelSelection | null } = {
    model: input.overrideModel === undefined ? modelSelection : null,
  };
  const callerId = ThreadId.make("thread:caller");
  const callerShell = {
    id: callerId,
    projectId,
    modelSelection,
    deletedAt: null,
    archivedAt: null,
    activeRunId: "run:caller",
    providerInstanceId: modelSelection.instanceId,
    runtimeMode: "full-access",
    interactionMode: "default",
  } as unknown as OrchestrationV2ThreadShell;
  const launchedResult = (launch: {
    readonly threadId?: ThreadId | undefined;
    readonly projectId?: ProjectId | undefined;
  }) => ({
    threadId: launch.threadId ?? ThreadId.make("thread:launched"),
    link: "link",
    projectId: launch.projectId ?? projectId,
    modelSelection,
    runId: null,
    status: null,
  });
  const layerDependencies = Layer.mergeAll(
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Effect.succeed(input.providers ?? []),
      refreshWorkspaceSnapshot: () => Effect.succeed(input.providers ?? []),
    }),
    ServerSettings.layerTest({
      fallbackModelSelection: input.fallbackModel ?? null,
      ...(input.defaultRuntimeMode === undefined
        ? {}
        : { defaultRuntimeMode: input.defaultRuntimeMode }),
      ...(input.newWorktreesStartFromOrigin === undefined
        ? {}
        : { newWorktreesStartFromOrigin: input.newWorktreesStartFromOrigin }),
      ...(input.defaultThreadEnvMode === undefined
        ? {}
        : { defaultThreadEnvMode: input.defaultThreadEnvMode }),
      ...(input.overrideModel === undefined
        ? {}
        : {
            projectSettingsFolded: true,
            projectSettingsOverrides: {
              [projectId]: {
                defaultModelSelection: input.overrideModel,
                ...(input.overrideScripts === undefined
                  ? {}
                  : { defaultProjectScripts: input.overrideScripts }),
              },
            },
          }),
    }),
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment"),
      requestNamespace: "client:session-1",
      thread:
        input.caller === undefined
          ? undefined
          : {
              threadId: callerId,
              providerSessionId: "session-1",
              providerInstanceId: modelSelection.instanceId,
            },
      client:
        input.caller === undefined
          ? {
              sessionId: "session-1",
              label: "Claude Code",
              access: input.runtimeModeCeiling,
              hostedAppUrl: input.hostedAppUrl,
            }
          : undefined,
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      // A thread exists once a launch started it.
      getThreadShell: (threadId) => {
        if (input.caller !== undefined && threadId === callerId) return Effect.succeed(callerShell);
        const launch = input.launched.find((candidate) => candidate.threadId === threadId);
        return Effect.succeed(
          launch === undefined
            ? null
            : ({
                id: launch.threadId,
                projectId: launch.projectId,
                modelSelection: launch.modelSelection,
                deletedAt: null,
              } as unknown as OrchestrationV2ThreadShell),
        );
      },
      getThreadRecords: (threadId) =>
        Effect.succeed({
          thread: { ...callerShell, id: threadId, customMode: input.caller?.customMode ?? null },
        } as never),
    }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({
      checkWorktreeBase: input.checkWorktreeBase ?? (() => Effect.void),
      launch: (launch) => {
        input.launched.push(launch);
        if (input.refusedByCeiling) {
          return Effect.fail(
            new ThreadLaunch.ThreadLaunchError({
              operation: "create-thread",
              commandId: launch.commandId,
              projectId: launch.projectId,
              cause: new OrchestratorRuntimeModeAboveCeilingError({
                commandId: launch.commandId,
                threadId: launch.threadId ?? ThreadId.make("thread:refused"),
                refused: "mode",
                runtimeMode: launch.runtimeMode,
                maxRuntimeMode: "approval-required",
                organization: "Example Corp",
              }),
            }),
          );
        }
        return Effect.succeed({
          threadId: launch.threadId,
          projection: {
            thread: {
              id: launch.threadId,
              projectId: launch.projectId,
              title: launch.title,
              modelSelection: launch.modelSelection,
              customMode:
                launch.customMode === undefined
                  ? null
                  : { status: "on", skill: launch.customMode, updatedAt: "2026-01-01T00:00:00Z" },
            },
            runs: [],
          },
          resumed: false,
        } as unknown as ThreadLaunch.ThreadLaunchResult);
      },
    }),
    Layer.mock(Project.ProjectService)({
      getById: (id) =>
        Effect.succeed(
          id === projectId
            ? Option.some({
                id,
                workspaceRoot: input.workspaceRoot ?? "/projects/client-target",
                defaultModelSelection: projectDefaults.model,
              } as unknown as ProjectRecord)
            : Option.none(),
        ),
      workspaceScanDirectory: Effect.succeed,
    }),
    Layer.mock(PeerForwarding.PeerForwarding)({
      call: (_scope, _tool, _environmentId, params) => {
        input.forwarded?.push(params);
        return Effect.succeed(launchedResult({}) as never);
      },
    }),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: () => Effect.succeed(false),
    }),
    DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
    input.caller?.home === true
      ? Layer.mergeAll(
          Layer.mock(HomeService.HomeService)({
            isHome: (threadId) => Effect.succeed(threadId === callerId),
          }),
          Layer.mock(FleetService.FleetService)({
            execute: (call) => {
              input.fleet?.push(call);
              return Effect.succeed(
                launchedResult(call.request.input as Parameters<typeof launchedResult>[0]),
              );
            },
          }),
        )
      : Layer.empty,
    input.defaultWorkspaceStrategy === undefined
      ? Layer.empty
      : Layer.succeed(DefaultWorkspaceStrategy.DefaultWorkspaceStrategy, {
          forProject: () => Effect.succeed(input.defaultWorkspaceStrategy!),
        }),
  ).pipe(
    Layer.provideMerge(GitVcsDriver.layer),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-client-launch-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return { projectId, modelSelection, projectDefaults, dependencies: layerDependencies };
};

const launchFromThread = Effect.fn("test.launchFromThread")(function* (
  callerMode: ThreadCustomMode | null,
  params: {
    readonly customMode?: string | null;
    readonly environmentId?: EnvironmentId;
    readonly home?: true;
  } = {},
) {
  const { home, ...rest } = params;
  const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
  const fleet: Array<FleetInvokeInput> = [];
  const forwarded: Array<unknown> = [];
  const { projectId, dependencies } = clientLaunchHarness({
    runtimeModeCeiling: "full-access",
    launched,
    fleet,
    forwarded,
    caller: { customMode: callerMode, ...(home === undefined ? {} : { home }) },
  });
  const toolkit = yield* ProjectToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
    ),
  );
  const result = yield* toolkit
    .handle("t3_thread_launch", { projectId, title: "Fix", message: "Fix the bug", ...rest })
    .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
  return { result: result.at(-1)?.result, launched, fleet, forwarded };
});

const customMode = (status: "on" | "off", skill: string): ThreadCustomMode => ({
  status,
  skill,
  updatedAt: "2026-01-01T00:00:00Z",
});

it.effect("a thread's launch keeps the caller's custom mode on", () =>
  Effect.gen(function* () {
    const { result, launched } = yield* launchFromThread(customMode("on", "t3-pstack:poteto-mode"));
    expect(launched[0]?.customMode).toBe("t3-pstack:poteto-mode");
    expect(result).toMatchObject({ customMode: "t3-pstack:poteto-mode" });
  }),
);

it.effect("a launch with customMode null starts without the caller's mode", () =>
  Effect.gen(function* () {
    const { result, launched } = yield* launchFromThread(
      customMode("on", "t3-pstack:poteto-mode"),
      { customMode: null },
    );
    expect(launched[0]?.customMode).toBeUndefined();
    expect(result).toMatchObject({ customMode: null });
  }),
);

it.effect("a launch that names a skill gets it instead of the caller's mode", () =>
  Effect.gen(function* () {
    const { result, launched } = yield* launchFromThread(
      customMode("on", "t3-pstack:poteto-mode"),
      { customMode: "review" },
    );
    expect(launched[0]?.customMode).toBe("review");
    expect(result).toMatchObject({ customMode: "review" });
  }),
);

it.effect("a caller with no mode on launches a thread with none", () =>
  Effect.gen(function* () {
    for (const callerMode of [null, customMode("off", "t3-pstack:poteto-mode")]) {
      const { result, launched } = yield* launchFromThread(callerMode);
      expect(launched[0]?.customMode).toBeUndefined();
      expect(result).toMatchObject({ customMode: null });
    }
  }),
);

it.effect("a launch in a linked environment sends only a mode it names", () =>
  Effect.gen(function* () {
    const environmentId = EnvironmentId.make("environment:laptop");
    const callerMode = customMode("on", "t3-pstack:poteto-mode");
    const inherited = yield* launchFromThread(callerMode, { environmentId });
    const named = yield* launchFromThread(callerMode, { environmentId, customMode: "review" });
    expect(inherited.launched).toHaveLength(0);
    expect(inherited.forwarded).toHaveLength(1);
    expect(inherited.forwarded[0]).not.toHaveProperty("customMode");
    expect(named.forwarded[0]).toMatchObject({ customMode: "review" });
  }),
);

it.effect("Home's launch without attachments keeps Home's custom mode on", () =>
  Effect.gen(function* () {
    const { fleet } = yield* launchFromThread(customMode("on", "t3-pstack:poteto-mode"), {
      home: true,
    });
    expect(fleet).toHaveLength(1);
    expect(fleet[0]?.request).toMatchObject({
      op: "threads.launch",
      input: { customMode: "t3-pstack:poteto-mode" },
    });
  }),
);

it.effect("a launch that names no workspace gets the project's default, unless delegated", () =>
  Effect.gen(function* () {
    const projectDefault = {
      type: "worktree",
      baseRef: "origin/main",
      startFromOrigin: true,
    } as const;
    const delegatedFrom = {
      environmentId: EnvironmentId.make("environment:linked"),
      threadId: ThreadId.make("thread:linked-parent"),
      title: "Parent",
    };
    const cases = [
      { params: {}, expected: projectDefault },
      { params: { delegatedFrom }, expected: { type: "root" } },
      { params: { workspaceStrategy: { type: "root" } as const }, expected: { type: "root" } },
    ];
    for (const { params, expected } of cases) {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, dependencies } = clientLaunchHarness({
        runtimeModeCeiling: "auto",
        launched,
        defaultWorkspaceStrategy: projectDefault,
      });
      const toolkit = yield* ProjectToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
            Layer.provide(dependencies),
          ),
        ),
      );
      yield* toolkit
        .handle("t3_thread_launch", { title: "Fix", projectId, ...params })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));

      expect(launched.map((launch) => launch.workspaceStrategy)).toEqual([expected]);
    }
  }),
);
