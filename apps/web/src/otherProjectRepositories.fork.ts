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
import { useGT } from "gt-react";
import { create } from "zustand";

import { type DraftId, useComposerDraftStore } from "./composerDraftStore";
import { useWorktreeRepositoryChoices } from "./hooks/useWorktreeRepositoryChoices";
import { useProjects } from "./state/entities";
import { serverEnvironment } from "./state/server";

const useChosenByDraft = create<Readonly<Record<DraftId, ReadonlyArray<string>>>>()(() => ({}));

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
  const ownRoot = normalizeProjectPathForComparison(input.project.workspaceRoot);
  // A folder holding the project would be the worktree folder itself, so it gets no checkout.
  const holdsProject = (root: string) =>
    ownRoot.startsWith(root.replace(/[\\/]$/, "") + (root.includes("\\") ? "\\" : "/"));
  return input.projects
    .filter((candidate) => {
      const root = normalizeProjectPathForComparison(candidate.workspaceRoot);
      return (
        candidate.environmentId === input.project.environmentId &&
        candidate.id !== input.project.id &&
        candidate.archivedAt == null &&
        !isScratchProject(candidate, input.scratchWorkspaceRoot) &&
        !isHomeProject(candidate, input.homeWorkspaceRoot) &&
        !reached.has(root) &&
        !holdsProject(root)
      );
    })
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

function useOtherProjectRepositories(
  project: EnvironmentProject | null,
  draftId: DraftId | null,
): {
  readonly candidates: ReadonlyArray<EnvironmentProject>;
  readonly chosen: ReadonlyArray<string>;
} | null {
  const projects = useProjects();
  const serverConfig = useAtomValue(
    serverEnvironment.configValueAtom(project?.environmentId ?? null),
  );
  const chosenRoots = useChosenByDraft((byDraft) =>
    draftId === null ? undefined : byDraft[draftId],
  );
  if (project === null || draftId === null) return null;
  const candidates = otherProjectCandidates({
    project,
    projects,
    scratchWorkspaceRoot: serverConfig?.scratchWorkspaceRoot,
    homeWorkspaceRoot: serverConfig?.homeWorkspaceRoot,
  });
  if (candidates.length === 0) return null;
  const wanted = new Set(chosenRoots ?? []);
  return {
    candidates,
    chosen: candidates.flatMap((candidate) =>
      wanted.has(candidate.workspaceRoot) ? [candidate.workspaceRoot] : [],
    ),
  };
}

export interface DraftOtherProjects {
  readonly candidates: ReadonlyArray<EnvironmentProject>;
  readonly chosen: ReadonlyArray<string>;
  readonly toggle: (root: string) => void;
}

export function useDraftOtherProjects(
  project: EnvironmentProject | null,
  draftId: DraftId | null,
): DraftOtherProjects | null {
  const startsNewWorktree = useComposerDraftStore((store) => {
    const session = draftId === null ? null : store.getDraftSession(draftId);
    return session?.envMode === "worktree" && session.worktreePath === null;
  });
  const other = useOtherProjectRepositories(project, draftId);
  // Until the project's own folders are known, a send cannot add to its default.
  const { choices } = useWorktreeRepositoryChoices(project);
  if (!startsNewWorktree || other === null || choices === null || draftId === null) return null;
  const { candidates, chosen } = other;
  return {
    candidates,
    chosen,
    toggle: (root) =>
      useChosenByDraft.setState({
        [draftId]: chosen.includes(root)
          ? chosen.filter((path) => path !== root)
          : [...chosen, root],
      }),
  };
}

export function useTitleWithOtherProjects(
  title: string | null,
  others: DraftOtherProjects | null,
): string | null {
  const gt = useGT();
  if (title === null || others === null || others.chosen.length === 0) return title;
  if (others.chosen.length > 1) return gt`${{ title }} and ${{ count: others.chosen.length }} more`;
  const other = others.candidates.find((candidate) => candidate.workspaceRoot === others.chosen[0]);
  return other ? gt`${{ title }} and ${{ other: other.title }}` : title;
}

export function useWorktreeRepositoriesWithOtherProjects(input: {
  readonly project: EnvironmentProject | null;
  readonly newDraftId: DraftId | null;
  readonly choices: ReadonlyArray<WorktreeRepositoryChoice> | null;
  readonly selection: WorktreeRepositorySelection;
}): ReadonlyArray<{ readonly path: string }> | undefined {
  const other = useOtherProjectRepositories(input.project, input.newDraftId);
  return withOtherProjectRepositories({
    selection: input.selection,
    choices: input.choices,
    extraRoots: other?.chosen ?? [],
  });
}
