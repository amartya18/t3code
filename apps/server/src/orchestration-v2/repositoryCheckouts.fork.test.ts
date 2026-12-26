import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";

import { pullRequestRepositoryPaths } from "./repositoryCheckouts.fork.ts";

const project = {
  id: ProjectId.make("t3code"),
  workspaceRoot: "/devroot/t3code",
  trackedFolders: [{ name: "docs", path: "/devroot/t3code/docs" }],
};
const projects = [project, { id: ProjectId.make("vault"), workspaceRoot: "/devroot/vault" }];

describe("pullRequestRepositoryPaths", () => {
  it("a worktree thread also looks in other projects' repositories", () => {
    expect([...pullRequestRepositoryPaths(project, projects, true)]).toEqual([
      "/devroot/t3code/docs",
      "/devroot/vault",
    ]);
  });

  it("a thread in the shared checkout looks only in the project's tracked repositories", () => {
    expect([...pullRequestRepositoryPaths(project, projects, false)]).toEqual([
      "/devroot/t3code/docs",
    ]);
  });
});
