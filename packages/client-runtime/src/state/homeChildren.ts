import { isHomeLaunchedThreadId } from "@t3tools/contracts/home";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import { resolveThreadWorkingStartedAt, type EnvironmentThreadShell } from "./models.ts";
import { isThreadWorking } from "./threadInbox.ts";

export type HomeChildAttention = "approval" | "question" | "working";
export type HomeChildState = "needs-you" | "running" | "done" | "failed";

export type HomeChildShell = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "title"
  | "archivedAt"
  | "settledOverride"
  | "hasActionableProposedPlan"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingUserInputAt"
  | "interactionMode"
  | "latestUserMessageAt"
  | "latestUserAuthoredMessageAt"
  | "runtime"
  | "latestRun"
  | "updatedAt"
  | "pullRequests"
> & {
  readonly source: Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest">;
};

export interface HomeChild {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly state: HomeChildState;
  readonly need: "approval" | "question" | null;
  readonly since: string;
  readonly askedAt?: string;
  readonly remote: boolean;
}

/** An ask card in Main that is still open. */
export interface HomeOpenAsk {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly since: string;
  readonly need?: "approval";
}

export interface HomePullRequest {
  readonly number: number;
  readonly title: string;
  readonly url: string;
}

export interface HomeChildren {
  readonly needsYou: ReadonlyArray<HomeChild>;
  readonly running: ReadonlyArray<HomeChild>;
  readonly recent: ReadonlyArray<HomeChild>;
  readonly total: number;
  readonly openPullRequests: ReadonlyArray<HomePullRequest>;
}

export const EMPTY_HOME_CHILDREN: HomeChildren = {
  needsYou: [],
  running: [],
  recent: [],
  total: 0,
  openPullRequests: [],
};

const ATTENTION: ReadonlyArray<readonly [HomeChildAttention, (shell: HomeChildShell) => boolean]> =
  [
    [
      "approval",
      (shell) => shell.hasPendingApprovals || shell.pendingSubagentRequest === "approval",
    ],
    [
      "question",
      (shell) => shell.hasPendingUserInput || shell.pendingSubagentRequest === "user_input",
    ],
    ["working", isThreadWorking],
  ];

export const isHomeChild = (shell: HomeChildShell) =>
  isHomeLaunchedThreadId(shell.id) && shell.archivedAt === null;

export const homeChildAttention = (shell: HomeChildShell): HomeChildAttention | null =>
  ATTENTION.find(([, applies]) => applies(shell))?.[0] ?? null;

export const rollUpHomeAttention = (
  attentions: ReadonlyArray<HomeChildAttention | null>,
): HomeChildAttention | null =>
  ATTENTION.find(([attention]) => attentions.includes(attention))?.[0] ?? null;

function presentHomeChild(shell: HomeChildShell, homeRef: ScopedThreadRef): HomeChild {
  const attention = homeChildAttention(shell);
  const need = attention === "working" ? null : attention;
  const failed = shell.runtime?.status === "failed" || shell.latestRun?.status === "failed";
  const state: HomeChildState =
    need !== null ? "needs-you" : attention === "working" ? "running" : failed ? "failed" : "done";
  const request = shell.source.pendingRuntimeRequest;
  const pendingAt =
    shell.hasPendingApprovals && request
      ? DateTime.formatIso(request.createdAt)
      : shell.pendingUserInputAt;
  const since =
    state === "needs-you"
      ? pendingAt
      : state === "running"
        ? (resolveThreadWorkingStartedAt(shell) ?? shell.latestRun?.startedAt)
        : shell.latestRun?.completedAt;
  return {
    ref: scopeThreadRef(shell.environmentId, shell.id),
    title: shell.title,
    state,
    need,
    since: since ?? shell.updatedAt,
    ...(need === "question" && since ? { askedAt: since } : {}),
    remote: shell.environmentId !== homeRef.environmentId,
  };
}

const oldestFirst = (left: HomeChild, right: HomeChild) => left.since.localeCompare(right.since);

/** The Orchestrator, only while it waits on the user: its question is Main's to show. */
const orchestratorAsking = (shell: HomeChildShell | undefined): Array<HomeChildShell> => {
  if (shell === undefined) return [];
  const attention = homeChildAttention(shell);
  return attention === "approval" || attention === "question" ? [shell] : [];
};

const asNeed = (ask: HomeOpenAsk) =>
  ask.need === "approval"
    ? { state: "needs-you" as const, need: "approval" as const, since: ask.since }
    : {
        state: "needs-you" as const,
        need: "question" as const,
        since: ask.since,
        askedAt: ask.since,
      };

/** Each thread with an open ask needs you, so the count matches the cards and its list. */
function withOpenAsks(
  children: ReadonlyArray<HomeChild>,
  openAsks: ReadonlyArray<HomeOpenAsk>,
  homeRef: ScopedThreadRef,
): Array<HomeChild> {
  const asks = new Map<string, HomeOpenAsk>();
  for (const ask of openAsks) {
    const key = scopedThreadKey(ask.ref);
    const earlier = asks.get(key);
    if (earlier === undefined || ask.since < earlier.since) asks.set(key, ask);
  }
  const merged = children.map((child) => {
    const ask = asks.get(scopedThreadKey(child.ref));
    if (ask === undefined) return child;
    asks.delete(scopedThreadKey(child.ref));
    return child.state === "needs-you" ? child : { ...child, ...asNeed(ask) };
  });
  for (const ask of asks.values()) {
    merged.push({
      ref: ask.ref,
      title: ask.title,
      ...asNeed(ask),
      remote: ask.ref.environmentId !== homeRef.environmentId,
    });
  }
  return merged;
}

export function selectHomeChildren(
  shells: ReadonlyArray<HomeChildShell>,
  homeRef: ScopedThreadRef,
  orchestrator?: HomeChildShell,
  openAsks: ReadonlyArray<HomeOpenAsk> = [],
): HomeChildren {
  const launched = shells.filter(isHomeChild);
  const asking = orchestratorAsking(orchestrator);
  if (launched.length === 0 && asking.length === 0 && openAsks.length === 0) {
    return EMPTY_HOME_CHILDREN;
  }
  const children = withOpenAsks(
    [...asking, ...launched].map((shell) => presentHomeChild(shell, homeRef)),
    openAsks,
    homeRef,
  );
  const openPullRequests = new Map<string, HomePullRequest & { readonly at: number }>();
  for (const shell of launched) {
    for (const link of shell.pullRequests) {
      if (link.snapshot?.state !== "open") continue;
      const at = Date.parse(link.snapshot.updatedAt ?? link.linkedAt);
      if ((openPullRequests.get(link.url)?.at ?? -Infinity) >= at) continue;
      openPullRequests.set(link.url, {
        number: link.number,
        title: link.snapshot.title,
        url: link.url,
        at,
      });
    }
  }
  return {
    needsYou: children.filter((child) => child.state === "needs-you").sort(oldestFirst),
    running: children.filter((child) => child.state === "running").sort(oldestFirst),
    recent: children
      .filter((child) => child.state === "done" || child.state === "failed")
      .sort((left, right) => oldestFirst(right, left)),
    total: children.length,
    openPullRequests: [...openPullRequests.values()]
      .sort((left, right) => right.at - left.at)
      .map(({ at: _at, ...pullRequest }) => pullRequest),
  };
}

const sameChild = (left: HomeChild, right: HomeChild) =>
  left.ref.environmentId === right.ref.environmentId &&
  left.ref.threadId === right.ref.threadId &&
  left.title === right.title &&
  left.state === right.state &&
  left.need === right.need &&
  left.askedAt === right.askedAt &&
  left.since === right.since &&
  left.remote === right.remote;

const samePullRequest = (left: HomePullRequest, right: HomePullRequest) =>
  left.number === right.number && left.title === right.title && left.url === right.url;

function sameList<A>(
  left: ReadonlyArray<A>,
  right: ReadonlyArray<A>,
  same: (left: A, right: A) => boolean,
) {
  return left.length === right.length && left.every((value, index) => same(value, right[index]!));
}

export const sameHomeChildren = (left: HomeChildren, right: HomeChildren) =>
  left.total === right.total &&
  sameList(left.needsYou, right.needsYou, sameChild) &&
  sameList(left.running, right.running, sameChild) &&
  sameList(left.recent, right.recent, sameChild) &&
  sameList(left.openPullRequests, right.openPullRequests, samePullRequest);
