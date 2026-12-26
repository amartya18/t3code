import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";

// A worktree thread can also check out other projects' repositories, so their roots count too.
export const pullRequestRepositoryPaths = (
  project: Pick<OrchestrationProjectShell, "id" | "trackedFolders">,
  projects: ReadonlyArray<Pick<OrchestrationProjectShell, "id" | "workspaceRoot">>,
  worktree: boolean,
) =>
  new Set([
    ...(project.trackedFolders ?? []).map((folder) => folder.path),
    ...(worktree
      ? projects.filter((other) => other.id !== project.id).map((other) => other.workspaceRoot)
      : []),
  ]);
