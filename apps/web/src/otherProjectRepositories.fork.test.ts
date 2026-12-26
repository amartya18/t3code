import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { resolveWorktreeRepositorySelection } from "@t3tools/client-runtime/state/thread-repositories";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  otherProjectCandidates,
  otherProjectsInTaskFolder,
  withOtherProjectRepositories,
} from "./otherProjectRepositories.fork";

const environmentId = EnvironmentId.make("environment-primary");

const project = (
  id: string,
  workspaceRoot: string,
  overrides: Partial<EnvironmentProject> = {},
): EnvironmentProject => ({
  id: ProjectId.make(id),
  environmentId,
  title: id,
  workspaceRoot,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-12-10T00:00:00.000Z",
  updatedAt: "2026-12-10T00:00:00.000Z",
  ...overrides,
});

describe("other projects a new worktree thread can take", () => {
  it("offers active projects on the same machine the project does not already reach", () => {
    const main = project("main", "/work/main", {
      trackedFolders: [{ path: "/work/shared", name: "shared" }],
    });
    const candidates = otherProjectCandidates({
      project: main,
      projects: [
        main,
        project("vault", "/work/vault"),
        project("api", "/work/api"),
        project("shared", "/work/shared"),
        project("work", "/work"),
        project("mainline", "/work/mainline"),
        project("old", "/work/old", { archivedAt: "2026-12-01T00:00:00.000Z" }),
        project("scratch", "/scratch/one", { isScratch: true }),
        project("home", "/home-root"),
        project("remote", "/work/remote", {
          environmentId: EnvironmentId.make("environment-remote"),
        }),
      ],
      scratchWorkspaceRoot: "/scratch",
      homeWorkspaceRoot: "/home-root",
    });
    expect(candidates.map((candidate) => candidate.title)).toEqual(["api", "mainline", "vault"]);
  });
});

describe("repositories a new worktree thread sends with other projects", () => {
  const choices = [
    { repositoryPath: "/work/main/a", name: "a" },
    { repositoryPath: "/work/main/b", name: "b" },
  ];

  it("leaves the server's default alone without extras", () => {
    const selection = resolveWorktreeRepositorySelection({ choices, chosen: undefined });
    expect(withOtherProjectRepositories({ selection, choices, extraRoots: [] })).toBeUndefined();
  });

  it("sends the default the checklist shows plus the extras", () => {
    const selection = resolveWorktreeRepositorySelection({ choices, chosen: undefined });
    expect(
      withOtherProjectRepositories({ selection, choices, extraRoots: ["/work/vault"] }),
    ).toEqual([{ path: "/work/main/a" }, { path: "/work/main/b" }, { path: "/work/vault" }]);
  });

  it("adds the extras to an explicit choice, including none", () => {
    const selection = resolveWorktreeRepositorySelection({ choices, chosen: [] });
    expect(
      withOtherProjectRepositories({ selection, choices, extraRoots: ["/work/vault"] }),
    ).toEqual([{ path: "/work/vault" }]);
  });

  it("holds the extras back while the project's folders are unknown", () => {
    const selection = resolveWorktreeRepositorySelection({ choices: null, chosen: undefined });
    expect(
      withOtherProjectRepositories({ selection, choices: null, extraRoots: ["/work/vault"] }),
    ).toBeUndefined();
  });
});

describe("other projects a started thread works in", () => {
  it("names the projects whose repositories sit in the thread's task folder", () => {
    const lib = project("lib", "/repos/lib");
    const elsewhere = project("lib-remote", "/repos/lib", {
      environmentId: EnvironmentId.make("environment-remote"),
    });
    const repository = (repositoryPath: string) => ({
      repositoryPath,
      worktreePath: `/task${repositoryPath}`,
      name: repositoryPath,
    });
    expect(
      otherProjectsInTaskFolder(
        { repositories: [repository("/repos/lib/"), repository("/repos/app/packages")] },
        [project("app", "/repos/app"), lib, elsewhere],
        environmentId,
      ),
    ).toEqual([lib]);
    expect(otherProjectsInTaskFolder(null, [lib], environmentId)).toEqual([]);
  });
});
