import { useAtomValue } from "@effect/atom-react";
import {
  isHomeProject,
  isScratchProject,
  normalizeProjectPathForComparison,
} from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import type {
  WorktreeRepositoryChoice,
  WorktreeRepositorySelection,
} from "@t3tools/client-runtime/state/thread-repositories";
import { useGT, useLocale } from "gt-react";
import { create } from "zustand";

import { type DraftId, useComposerDraftStore } from "./composerDraftStore";
import { useWorktreeRepositoryChoices } from "./hooks/useWorktreeRepositoryChoices";
import { useProjects } from "./state/entities";
import { filesystemEnvironment } from "./state/filesystem";
import { useEnvironmentQueryData } from "./state/query";
import { serverEnvironment } from "./state/server";
import { environmentThreadShells } from "./state/threads";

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
 * Extra roots turn the server's default into an explicit list, which must match the checklist's
 * default. Until the project's folders are known there is no list to extend.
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

function useStartsNewWorktree(draftId: DraftId | null) {
  return useComposerDraftStore((store) => {
    const session = draftId === null ? null : store.getDraftSession(draftId);
    return session?.envMode === "worktree" && session.worktreePath === null;
  });
}

export function useDraftOtherProjects(
  project: EnvironmentProject | null,
  draftId: DraftId | null,
): DraftOtherProjects | null {
  const startsNewWorktree = useStartsNewWorktree(draftId);
  const other = useOtherProjectRepositories(project, draftId);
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

function useTitleWithProjects(
  title: string | null,
  others: ReadonlyArray<{ readonly title: string }>,
): string | null {
  const gt = useGT();
  const [first] = others;
  if (title === null || first === undefined) return title;
  if (others.length > 1) return gt`${{ title }} and ${{ count: others.length }} more`;
  return gt`${{ title }} and ${{ other: first.title }}`;
}

export function useTitleWithOtherProjects(
  title: string | null,
  others: DraftOtherProjects | null,
): string | null {
  const chosen = others?.chosen ?? [];
  return useTitleWithProjects(
    title,
    others?.candidates.filter((candidate) => chosen.includes(candidate.workspaceRoot)) ?? [],
  );
}

export function otherProjectsInTaskFolder(
  taskFolder: Pick<TaskFolder, "repositories"> | null | undefined,
  projects: ReadonlyArray<EnvironmentProject>,
  environmentId: EnvironmentId,
): ReadonlyArray<EnvironmentProject> {
  const repositoryPaths = new Set(
    (taskFolder?.repositories ?? []).map((repository) =>
      normalizeProjectPathForComparison(repository.repositoryPath),
    ),
  );
  return projects.filter(
    (project) =>
      project.environmentId === environmentId &&
      repositoryPaths.has(normalizeProjectPathForComparison(project.workspaceRoot)),
  );
}

export function useThreadOtherProjects(
  threadRef: ScopedThreadRef,
  title: string | null,
  live = true,
): { readonly projects: ReadonlyArray<EnvironmentProject>; readonly title: string | null } {
  const projects = useProjects();
  const worktreePath = useAtomValue(
    environmentThreadShells.quietThreadShellAtom(threadRef),
    (shell) => shell?.worktreePath ?? null,
  );
  const hasOtherProjects =
    projects.filter((project) => project.environmentId === threadRef.environmentId).length > 1;
  const taskFolder = useEnvironmentQueryData(
    live && hasOtherProjects && worktreePath !== null
      ? filesystemEnvironment.taskFolder({
          environmentId: threadRef.environmentId,
          input: { worktreePath },
        })
      : null,
  )?.taskFolder;
  const others = otherProjectsInTaskFolder(taskFolder, projects, threadRef.environmentId);
  const locale = useLocale();
  return {
    projects: others,
    title:
      title === null || others.length === 0
        ? title
        : new Intl.ListFormat(locale).format([title, ...others.map((project) => project.title)]),
  };
}

export function useWorktreeRepositoriesWithOtherProjects(input: {
  readonly project: EnvironmentProject | null;
  readonly newDraftId: DraftId | null;
  readonly choices: ReadonlyArray<WorktreeRepositoryChoice> | null;
  readonly selection: WorktreeRepositorySelection;
}): ReadonlyArray<{ readonly path: string }> | undefined {
  const startsNewWorktree = useStartsNewWorktree(input.newDraftId);
  const other = useOtherProjectRepositories(input.project, input.newDraftId);
  return withOtherProjectRepositories({
    selection: input.selection,
    choices: input.choices,
    extraRoots: startsNewWorktree ? (other?.chosen ?? []) : [],
  });
}
