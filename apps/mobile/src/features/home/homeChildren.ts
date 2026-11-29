import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { isHomeLaunchedThreadId, type ScopedThreadRef } from "@t3tools/contracts";

import { resolveThreadListV2RowStatus, type ThreadListV2Status } from "../threads/threadListV2";

export type HomeChildState = "needs-you" | "running" | "done" | "failed";

export interface HomeChild {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly state: HomeChildState;
  readonly status: ThreadListV2Status;
  readonly since: string;
}

export interface HomePullRequest {
  readonly key: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly environmentId: string;
  readonly projectId: string;
}

export interface HomeChildren {
  readonly needsYou: ReadonlyArray<HomeChild>;
  readonly running: ReadonlyArray<HomeChild>;
  readonly done: ReadonlyArray<HomeChild>;
  readonly total: number;
  readonly openPullRequests: ReadonlyArray<HomePullRequest>;
}

const EMPTY_HOME_CHILDREN: HomeChildren = {
  needsYou: [],
  running: [],
  done: [],
  total: 0,
  openPullRequests: [],
};

function childState(status: ThreadListV2Status, shell: EnvironmentThreadShell): HomeChildState {
  if (status === "approval" || status === "input") return "needs-you";
  if (isThreadWorking(shell)) return "running";
  if (status === "failed" || status === "limited") return "failed";
  return "done";
}

function childSince(state: HomeChildState, shell: EnvironmentThreadShell): string {
  if (state === "needs-you") return shell.pendingUserInputAt ?? shell.updatedAt;
  if (state === "running") return shell.latestRun?.startedAt ?? shell.updatedAt;
  return shell.latestRun?.completedAt ?? shell.updatedAt;
}

export function deriveHomeChildren(shells: ReadonlyArray<EnvironmentThreadShell>): HomeChildren {
  const launched = shells.filter(
    (shell) => isHomeLaunchedThreadId(shell.id) && shell.archivedAt === null,
  );
  if (launched.length === 0) return EMPTY_HOME_CHILDREN;
  const children = launched.map((shell): HomeChild => {
    const status = resolveThreadListV2RowStatus(shell);
    const state = childState(status, shell);
    return {
      ref: { environmentId: shell.environmentId, threadId: shell.id },
      title: shell.title,
      state,
      status,
      since: childSince(state, shell),
    };
  });
  const openPullRequests = launched.flatMap((shell) =>
    (shell.pullRequests ?? []).flatMap((pr): HomePullRequest[] =>
      pr.snapshot?.state === "open"
        ? [
            {
              key: `${shell.environmentId}:${pr.url}`,
              number: pr.number,
              title: pr.snapshot.title,
              url: pr.url,
              environmentId: shell.environmentId,
              projectId: shell.projectId,
            },
          ]
        : [],
    ),
  );
  return {
    needsYou: children.filter((child) => child.state === "needs-you"),
    running: children
      .filter((child) => child.state === "running")
      .sort((a, b) => a.since.localeCompare(b.since)),
    done: children
      .filter((child) => child.state === "done" || child.state === "failed")
      .sort((a, b) => b.since.localeCompare(a.since)),
    total: children.length,
    openPullRequests,
  };
}

export function resolveHomeRowStatus(
  own: ThreadListV2Status,
  children: HomeChildren,
): ThreadListV2Status {
  if (own === "approval" || children.needsYou.some((child) => child.status === "approval")) {
    return "approval";
  }
  if (own === "input" || children.needsYou.length > 0) return "input";
  if (own === "request" || own === "working") return own;
  if (children.running.length > 0) return "working";
  return own;
}

export function isSameLocalDay(nowMs: number, since: string): boolean {
  return new Date(nowMs).toDateString() === new Date(since).toDateString();
}

export function formatHomeChildElapsed(nowMs: number, since: string): string {
  const minutes = Math.max(0, Math.round((nowMs - Date.parse(since)) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
}
