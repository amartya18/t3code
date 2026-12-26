import { isHomeThreadId } from "@t3tools/contracts/home";
import type {
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
} from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import {
  agentActivityExpiresAt,
  isExpiredAgentActivityState,
  isTerminalPhase,
  MAX_ACTIVITY_ROWS,
  sanitizeAgentActivityAggregateState,
} from "./agentActivityPayloads.ts";

export function statusForPhase(phase: RelayAgentActivityState["phase"]): string {
  switch (phase) {
    case "waiting_for_approval":
      return "Approval";
    case "waiting_for_input":
      return "Input";
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
    case "starting":
      // Match the web sidebar's wording in Sidebar.logic.ts.
      return "Connecting";
    case "running":
      return "Working";
    case "stale":
      return "Waiting";
  }
}

function aggregateRowForState(state: RelayAgentActivityState) {
  return {
    environmentId: state.environmentId,
    threadId: state.threadId,
    projectTitle: state.projectTitle,
    threadTitle: state.threadTitle,
    modelTitle: state.modelTitle,
    phase: state.phase,
    status: statusForPhase(state.phase),
    updatedAt: state.updatedAt,
    deepLink: state.deepLink,
    ...(state.openPullRequestCount ? { openPullRequestCount: state.openPullRequestCount } : {}),
  };
}

export const TERMINAL_AGENT_ACTIVITY_DISPLAY_TTL_MS = 15 * 60 * 1_000;

function isRecentTerminalState(state: RelayAgentActivityState, nowMs: number): boolean {
  if (!isTerminalPhase(state)) {
    return false;
  }
  const updatedAtMs = Option.match(DateTime.make(state.updatedAt), {
    onNone: () => Number.NaN,
    onSome: (dt) => dt.epochMilliseconds,
  });
  if (Number.isNaN(updatedAtMs)) {
    return false;
  }
  return nowMs - updatedAtMs <= TERMINAL_AGENT_ACTIVITY_DISPLAY_TTL_MS;
}

/** When the relay stops showing every row of the aggregate, in epoch milliseconds. */
export function aggregateExpiresAt(aggregate: RelayAgentActivityAggregateState): number {
  return Math.max(
    0,
    ...aggregate.activities.map((row) =>
      row.phase === "completed" || row.phase === "failed"
        ? Date.parse(row.updatedAt) + TERMINAL_AGENT_ACTIVITY_DISPLAY_TTL_MS
        : agentActivityExpiresAt(row),
    ),
  );
}

export function makeAggregateState(input: {
  readonly activeStates: ReadonlyArray<RelayAgentActivityState>;
  readonly terminalState: RelayAgentActivityState | null;
  readonly nowMs: number;
  readonly homeDeepLink?: string | undefined;
}): RelayAgentActivityAggregateState | null {
  const activeStates = input.activeStates.filter(
    (state) => !isTerminalPhase(state) && !isExpiredAgentActivityState(state, input.nowMs),
  );
  const recentTerminalStates = input.activeStates
    .filter((state) => isRecentTerminalState(state, input.nowMs))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const terminalState = activeStates.length === 0 ? input.terminalState : null;
  const shownStates = (
    terminalState !== null
      ? [terminalState]
      : [
          ...[...activeStates].sort(
            (a, b) => activityPhasePriority(a.phase) - activityPhasePriority(b.phase),
          ),
          ...recentTerminalStates,
        ]
  ).sort((a, b) => displayRank(a) - displayRank(b));
  const newest = shownStates.reduce<RelayAgentActivityState | undefined>(
    (latest, state) =>
      latest === undefined || state.updatedAt.localeCompare(latest.updatedAt) > 0 ? state : latest,
    undefined,
  );
  if (newest === undefined) {
    return null;
  }
  const countedStates =
    terminalState === null
      ? [...activeStates, ...recentTerminalStates]
      : [
          terminalState,
          ...recentTerminalStates.filter(
            (state) =>
              state.environmentId !== terminalState.environmentId ||
              state.threadId !== terminalState.threadId,
          ),
        ];
  const needCount = activeStates.filter((state) => activityPhasePriority(state.phase) === 0).length;
  const openPullRequestCount = countedStates.reduce(
    (total, state) => total + (state.openPullRequestCount ?? 0),
    0,
  );
  return sanitizeAgentActivityAggregateState({
    title: "T3 Code",
    subtitle:
      activeStates.length > 0
        ? "Agent work in progress"
        : newest.phase === "failed"
          ? "Agent work failed"
          : "Agent work completed",
    activeCount: activeStates.length,
    updatedAt: newest.updatedAt,
    activities: shownStates.slice(0, MAX_ACTIVITY_ROWS).map(aggregateRowForState),
    ...(needCount > 0 ? { needCount } : {}),
    ...(openPullRequestCount > 0 ? { openPullRequestCount } : {}),
    ...(input.homeDeepLink === undefined ? {} : { homeDeepLink: input.homeDeepLink }),
  });
}

function displayRank(state: RelayAgentActivityState): number {
  if (isHomeThreadId(state.threadId)) return 0;
  return activityPhasePriority(state.phase) === 0 ? 1 : 2;
}

export function activityPhasePriority(phase: RelayAgentActivityState["phase"]): number {
  if (phase === "waiting_for_approval" || phase === "waiting_for_input") return 0;
  if (phase === "failed") return 1;
  if (phase === "starting" || phase === "running") return 2;
  return 3;
}
