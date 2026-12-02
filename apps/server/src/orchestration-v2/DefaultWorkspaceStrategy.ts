/** The workspace for an agent's launch that names none: the project's New threads setting, as the composer reads it. */
import type { ProjectId, ServerSettingsError } from "@t3tools/contracts";
import { resolveNewThreadEnvMode, resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

export class DefaultWorkspaceStrategy extends Context.Service<
  DefaultWorkspaceStrategy,
  {
    readonly forProject: (
      projectId: ProjectId,
    ) => Effect.Effect<
      ThreadLaunch.ThreadLaunchWorkspaceStrategy,
      ServerSettingsError | ThreadManagement.ThreadManagementError
    >;
  }
>()("t3/orchestration-v2/DefaultWorkspaceStrategy") {}

/** The project's default branch, on its primary remote when that has it. */
export const defaultWorktreeBaseRef = Effect.fn("DefaultWorkspaceStrategy.defaultWorktreeBaseRef")(
  function* (
    git: Pick<
      GitWorkflow.GitWorkflowService["Service"],
      "hasCommit" | "resolvePrimaryRemoteName" | "resolveDefaultBranchName"
    >,
    cwd: string,
  ) {
    const refExists = (refName: string) =>
      git.hasCommit({ cwd, refName }).pipe(Effect.orElseSucceed(() => false));
    const remoteName = yield* git
      .resolvePrimaryRemoteName(cwd)
      .pipe(Effect.orElseSucceed(() => null));
    const conventional = ["main", "master"];
    if (remoteName !== null) {
      const remoteDefault = yield* git
        .resolveDefaultBranchName(cwd, remoteName)
        .pipe(Effect.orElseSucceed(() => null));
      // Fetch does not update a recorded HEAD, so it can outlive the branch it names.
      for (const branch of remoteDefault === null
        ? conventional
        : [remoteDefault, ...conventional]) {
        // Launch resolves a bare name through a local branch's upstream, or else assumes `origin`.
        if (yield* refExists(`refs/remotes/${remoteName}/${branch}`)) {
          return `${remoteName}/${branch}`;
        }
      }
    }
    // Local-only repositories, or a remote with neither a usable HEAD nor a conventional branch.
    for (const branch of conventional) {
      if (yield* refExists(`refs/heads/${branch}`)) return branch;
    }
    return "main";
  },
);

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const git = yield* GitWorkflow.GitWorkflowService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const projectFiles = yield* T3ProjectFileLoader.T3ProjectFileLoader;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const threads = yield* ThreadManagement.ThreadManagementService;

  return DefaultWorkspaceStrategy.of({
    forProject: Effect.fn("DefaultWorkspaceStrategy.forProject")(function* (projectId) {
      const project = yield* projects.getById(projectId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
      if (project === undefined || (yield* launches.isNonGitProject(projectId)))
        return { type: "root" };
      const projectSettings = resolveProjectSettings(
        yield* serverSettings.getSettings,
        projectId,
        project,
        Option.getOrNull(yield* projectFiles.load(project.workspaceRoot)),
      );
      const envMode = resolveNewThreadEnvMode({
        projectSettings,
        workspaceRoot: project.workspaceRoot,
        newProjectsRoot: managedFolders.namedProjectsRoot,
        projectHasThreads:
          (yield* threads.listProjectThreads({ projectId, includeSubagents: false })).length > 0,
      });
      if (envMode === "local") return { type: "root" };
      return {
        type: "worktree",
        baseRef: yield* defaultWorktreeBaseRef(git, project.workspaceRoot),
        startFromOrigin: projectSettings.settings.newWorktreesStartFromOrigin,
      };
    }),
  });
});

export const layer = Layer.effect(DefaultWorkspaceStrategy, make);

/** The project's default, or its checkout on a server built without this service, as upstream launches. */
export const forProjectOrRoot = (projectId: ProjectId) =>
  Effect.serviceOption(DefaultWorkspaceStrategy).pipe(
    Effect.flatMap((defaults) =>
      Option.isSome(defaults)
        ? defaults.value.forProject(projectId)
        : Effect.succeed<ThreadLaunch.ThreadLaunchWorkspaceStrategy>({ type: "root" }),
    ),
  );
