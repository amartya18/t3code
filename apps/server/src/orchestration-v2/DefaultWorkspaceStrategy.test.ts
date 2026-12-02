import { assert, describe, it } from "@effect/vitest";
import {
  GitCommandError,
  type Project,
  ProjectId,
  ProviderInstanceId,
  type T3ProjectFile,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as DefaultWorkspaceStrategy from "./DefaultWorkspaceStrategy.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const projectId = ProjectId.make("project:launch-test");
const project = {
  id: projectId,
  title: "Project",
  workspaceRoot: "/repo",
  repositoryIdentity: null,
  faviconPath: null,
  defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.1-codex" },
  defaultThreadEnvMode: null,
  scripts: [],
  trackedFolders: [],
  pinnedAt: null,
  archivedAt: null,
  createdAt: "2026-06-20T00:00:00.000Z",
  updatedAt: "2026-06-20T00:00:00.000Z",
  deletedAt: null,
} as unknown as Project;

const onDefaultBranch = {
  type: "worktree",
  baseRef: "origin/main",
  startFromOrigin: true,
} as const;
const worktreeSetting = { defaultThreadEnvMode: "worktree" } as const;

interface Options {
  readonly serverSettings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly projectFile?: T3ProjectFile;
  readonly nonGit?: true;
  readonly namedProjectsRoot?: string;
  readonly projectHasThreads?: boolean;
}

const defaultFor = (options: Options) =>
  DefaultWorkspaceStrategy.DefaultWorkspaceStrategy.pipe(
    Effect.flatMap((defaults) => defaults.forProject(projectId)),
    Effect.provide(
      DefaultWorkspaceStrategy.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ServerSettings.layerTest(options.serverSettings),
            Layer.mock(ProjectService.ProjectService)({
              getById: () => Effect.succeedSome(project),
            }),
            Layer.mock(ThreadLaunch.ThreadLaunchService)({
              isNonGitProject: () => Effect.succeed(options.nonGit === true),
            }),
            Layer.mock(GitWorkflow.GitWorkflowService)({
              hasCommit: ({ refName }) => Effect.succeed(refName === "refs/remotes/origin/main"),
              resolvePrimaryRemoteName: () => Effect.succeed("origin"),
              resolveDefaultBranchName: () => Effect.succeed("main"),
            }),
            Layer.mock(T3ProjectFileLoader.T3ProjectFileLoader)({
              load: () => Effect.succeed(Option.fromUndefinedOr(options.projectFile)),
            }),
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: options.namedProjectsRoot ?? "/projects",
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              listProjectThreads: () =>
                Effect.succeed(
                  options.projectHasThreads === true ? [{ id: "thread" }] : [],
                ) as never,
            }),
          ),
        ),
      ),
    ),
  );

describe("a launch that names no workspace", () => {
  it.effect.each<{
    readonly name: string;
    readonly options: Options;
    readonly expected: ThreadLaunch.ThreadLaunchWorkspaceStrategy;
  }>([
    {
      name: "the worktree setting starts a worktree on the default branch",
      options: { serverSettings: worktreeSetting },
      expected: onDefaultBranch,
    },
    {
      name: "the new-worktree setting decides whether it starts from origin",
      options: { serverSettings: { ...worktreeSetting, newWorktreesStartFromOrigin: false } },
      expected: { ...onDefaultBranch, startFromOrigin: false },
    },
    {
      name: "the local setting stays in the project folder",
      options: { serverSettings: { defaultThreadEnvMode: "local" } },
      expected: { type: "root" },
    },
    {
      name: "a project set to local stays in its folder",
      options: {
        serverSettings: {
          ...worktreeSetting,
          projectSettingsFolded: true,
          projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: "local" } },
        },
      },
      expected: { type: "root" },
    },
    {
      name: "t3.json decides when the setting inherits",
      options: { projectFile: { defaultThreadEnvMode: "worktree" } },
      expected: onDefaultBranch,
    },
    {
      name: "a folder that is not a Git repository stays in its folder",
      options: { serverSettings: worktreeSetting, nonGit: true },
      expected: { type: "root" },
    },
    {
      name: "a new project folder's first thread stays in the folder, as in the composer",
      options: { serverSettings: worktreeSetting, namedProjectsRoot: "/" },
      expected: { type: "root" },
    },
    {
      name: "a new project folder's later threads follow the setting",
      options: { serverSettings: worktreeSetting, namedProjectsRoot: "/", projectHasThreads: true },
      expected: onDefaultBranch,
    },
  ])("$name", ({ options, expected }) =>
    Effect.gen(function* () {
      assert.deepEqual(yield* defaultFor(options), expected);
    }),
  );
});

describe("defaultWorktreeBaseRef", () => {
  it.effect.each([
    {
      name: "no remote, only master",
      remote: null,
      remoteDefault: null,
      refs: ["refs/heads/master"],
      baseRef: "master",
    },
    {
      name: "no remote, main and master",
      remote: null,
      remoteDefault: null,
      refs: ["refs/heads/main", "refs/heads/master"],
      baseRef: "main",
    },
    {
      name: "no remote, neither main nor master",
      remote: null,
      remoteDefault: null,
      refs: ["refs/heads/develop"],
      baseRef: "main",
    },
    {
      name: "no recorded HEAD, remote main and a stale local master",
      remote: "origin",
      remoteDefault: null,
      refs: ["refs/heads/master", "refs/remotes/origin/main"],
      baseRef: "origin/main",
    },
    {
      name: "no recorded HEAD, master only on the remote",
      remote: "origin",
      remoteDefault: null,
      refs: ["refs/remotes/origin/master"],
      baseRef: "origin/master",
    },
    {
      name: "no recorded HEAD, local main and master only on the remote",
      remote: "origin",
      remoteDefault: null,
      refs: ["refs/heads/main", "refs/remotes/origin/master"],
      baseRef: "origin/master",
    },
    {
      name: "no recorded HEAD, nothing conventional on the remote, local main",
      remote: "origin",
      remoteDefault: null,
      refs: ["refs/heads/main", "refs/remotes/origin/develop"],
      baseRef: "main",
    },
    {
      name: "a recorded HEAD whose branch is gone",
      remote: "origin",
      remoteDefault: "main",
      refs: ["refs/heads/main", "refs/remotes/origin/master"],
      baseRef: "origin/master",
    },
    {
      name: "a remote not called origin",
      remote: "upstream",
      remoteDefault: "develop",
      refs: ["refs/remotes/upstream/develop"],
      baseRef: "upstream/develop",
    },
    {
      name: "a remote not called origin, no recorded HEAD",
      remote: "upstream",
      remoteDefault: null,
      refs: ["refs/remotes/upstream/main"],
      baseRef: "upstream/main",
    },
  ])("$name starts from $baseRef", ({ remote, remoteDefault, refs, baseRef }) =>
    Effect.gen(function* () {
      const git = {
        hasCommit: ({ refName }: { readonly refName: string }) =>
          Effect.succeed(refs.includes(refName)),
        resolvePrimaryRemoteName: (cwd: string) =>
          remote === null
            ? Effect.fail(
                new GitCommandError({
                  operation: "GitVcsDriver.test",
                  command: "git",
                  cwd,
                  detail: "No git remote is configured.",
                }),
              )
            : Effect.succeed(remote),
        resolveDefaultBranchName: () => Effect.succeed(remoteDefault),
      };
      assert.equal(yield* DefaultWorkspaceStrategy.defaultWorktreeBaseRef(git, "/repo"), baseRef);
    }),
  );
});
