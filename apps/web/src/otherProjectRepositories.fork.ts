import { useAtomValue } from "@effect/atom-react";
import {
  isHomeProject,
  isScratchProject,
  normalizeProjectPathForComparison,
} from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type {
  WorktreeRepositoryChoice,
  WorktreeRepositorySelection,
} from "@t3tools/client-runtime/state/thread-repositories";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";
import { useProjects } from "./state/entities";
import { serverEnvironment } from "./state/server";

type ProjectRef = { readonly environmentId: EnvironmentId; readonly id: ProjectId };

interface OtherProjectRepositoriesStore {
  readonly chosenByProject: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly choose: (project: ProjectRef, roots: ReadonlyArray<string>) => void;
}

const projectKey = (project: ProjectRef) => `${project.environmentId}\u0000${project.id}`;

const useOtherProjectRepositoriesStore = create<OtherProjectRepositoriesStore>()(
  persist(
    (set) => ({
      chosenByProject: {},
      choose: (project, roots) =>
        set((state) => ({
          chosenByProject: { ...state.chosenByProject, [projectKey(project)]: roots },
        })),
    }),
    {
      name: "t3code:other-project-repositories:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
    },
  ),
);

export function chooseOtherProjectRepositories(
  project: ProjectRef,
  roots: ReadonlyArray<string>,
): void {
  useOtherProjectRepositoriesStore.getState().choose(project, roots);
}

export function otherProjectCandidates(input: {
  readonly project: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly scratchWorkspaceRoot: string | null | undefined;
  readonly homeWorkspaceRoot: string | null | undefined;
}): ReadonlyArray<EnvironmentProject> {
  const reached = new Set(
    [input.project.workspaceRoot, ...(input.project.trackedFolders ?? []).map((f) => f.path)].map(
      normalizeProjectPathForComparison,
    ),
  );
  return input.projects
    .filter(
      (candidate) =>
        candidate.environmentId === input.project.environmentId &&
        candidate.id !== input.project.id &&
        candidate.archivedAt == null &&
        !isScratchProject(candidate, input.scratchWorkspaceRoot) &&
        !isHomeProject(candidate, input.homeWorkspaceRoot) &&
        !reached.has(normalizeProjectPathForComparison(candidate.workspaceRoot)),
    )
    .toSorted((left, right) => left.title.localeCompare(right.title));
}

/**
 * With extras, the server's default becomes an explicit list, which must be the default the
 * checklist shows; while the project's folders are unknown there is no such list, so they wait.
 */
export function withOtherProjectRepositories(input: {
  readonly selection: WorktreeRepositorySelection;
  readonly choices: ReadonlyArray<WorktreeRepositoryChoice> | null;
  readonly extraRoots: ReadonlyArray<string>;
}): ReadonlyArray<{ readonly path: string }> | undefined {
  const { selection, extraRoots } = input;
  if (extraRoots.length === 0) return selection.strategyRepositories;
  if (selection.strategyRepositories === undefined && input.choices === null) return undefined;
  const own = selection.strategyRepositories ?? selection.selected.map((path) => ({ path }));
  return [...own, ...extraRoots.map((path) => ({ path }))];
}

export function useOtherProjectRepositories(project: EnvironmentProject | null): {
  readonly candidates: ReadonlyArray<EnvironmentProject>;
  readonly chosen: ReadonlyArray<string>;
} | null {
  const projects = useProjects();
  const serverConfig = useAtomValue(
    serverEnvironment.configValueAtom(project?.environmentId ?? null),
  );
  const remembered = useOtherProjectRepositoriesStore((state) =>
    project === null ? undefined : state.chosenByProject[projectKey(project)],
  );
  if (project === null) return null;
  const candidates = otherProjectCandidates({
    project,
    projects,
    scratchWorkspaceRoot: serverConfig?.scratchWorkspaceRoot,
    homeWorkspaceRoot: serverConfig?.homeWorkspaceRoot,
  });
  if (candidates.length === 0) return null;
  const wanted = new Set(remembered ?? []);
  return {
    candidates,
    chosen: candidates.flatMap((candidate) =>
      wanted.has(candidate.workspaceRoot) ? [candidate.workspaceRoot] : [],
    ),
  };
}

export function useWorktreeRepositoriesWithOtherProjects(input: {
  readonly newDraftProject: EnvironmentProject | null;
  readonly choices: ReadonlyArray<WorktreeRepositoryChoice> | null;
  readonly selection: WorktreeRepositorySelection;
}): ReadonlyArray<{ readonly path: string }> | undefined {
  const other = useOtherProjectRepositories(input.newDraftProject);
  return withOtherProjectRepositories({
    selection: input.selection,
    choices: input.choices,
    extraRoots: other?.chosen ?? [],
  });
}
