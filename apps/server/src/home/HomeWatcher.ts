import {
  type EnvironmentId,
  ProjectId,
  type RunId,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type HomeSettings } from "@t3tools/contracts/homeSettings";
import {
  type HomeWatchEvent,
  isHomeAgentThreadId,
  isHomeLaunchedThreadId,
  isHomeThreadId,
  FleetRequestReadResult,
  FleetRequestsListResult,
} from "@t3tools/contracts/home";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpThreadListItem,
  OrchestratorMcpThreadListResult,
  type OrchestratorMcpThreadStatus,
  OrchestratorMcpThreadReadResult,
} from "@t3tools/contracts/orchestratorMcp";
import { type PeerLinkName } from "@t3tools/contracts/peerLink";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import {
  type AgentAwarenessPhase,
  buildAgentAwarenessDeepLink,
  headlineForPhase,
} from "@t3tools/shared/agentAwareness";
import { isTerminalPhase } from "@t3tools/shared/agentActivityPayloads";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { threadStatus } from "../mcp/OrchestratorMcpService.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as DirectAgentActivity from "../relay/DirectAgentActivity.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  askText,
  attentionFrom,
  attentionOf,
  readAsk,
  readLatestReply,
  readPendingAsks,
  reportPreview,
} from "./agentStatus.ts";
import * as HomeService from "./HomeService.ts";

export interface WatchedThreadView {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly createdAtMs: number;
  readonly internal: boolean;
  readonly attention: ReturnType<typeof attentionFrom>;
  readonly completedRunId: RunId | null;
  readonly archived: boolean;
}

export interface WatchedThreadState {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly attention: string | null;
  readonly completedRunId: RunId | null;
  readonly ended: boolean;
}

const UNSEEN = { attention: null, completedRunId: null, ended: false };

export function viewOfShell(shell: OrchestrationV2ThreadShell | null): WatchedThreadView | null {
  if (shell === null || shell.deletedAt !== null) return null;
  return {
    threadId: shell.id,
    title: shell.title,
    createdAtMs: DateTime.toEpochMillis(shell.createdAt),
    internal: isHomeThreadId(shell.id) || shell.lineage.relationshipToParent === "subagent",
    attention: attentionOf(shell),
    completedRunId: threadStatus(shell) === "completed" ? shell.latestRunId : null,
    archived: shell.archivedAt !== null,
  };
}

function viewOfListItem(item: OrchestratorMcpThreadListItem): WatchedThreadView {
  return {
    threadId: item.threadId,
    title: item.title,
    createdAtMs: Date.parse(item.createdAt),
    internal: isHomeAgentThreadId(item.threadId) || item.relationshipToParent === "subagent",
    attention: attentionFrom(item),
    completedRunId: item.status === "completed" ? item.latestRunId : null,
    archived: false,
  };
}

function listedPhase(item: OrchestratorMcpThreadListItem): AgentAwarenessPhase | null {
  if (item.pendingRequest?.kind === "question") return "waiting_for_input";
  if (item.pendingRequest?.kind === "approval") return "waiting_for_approval";
  switch (item.status) {
    case "preparing":
    case "starting":
      return "starting";
    case "running":
    case "waiting":
      return "running";
    case "completed":
      return item.snoozed ? null : "completed";
    case "failed":
      return "failed";
    case "idle":
    case "queued":
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return null;
  }
}

function cardStateOfListItem(
  link: PeerLinkName,
  item: OrchestratorMcpThreadListItem,
  projectTitle: string,
): RelayAgentActivityState | null {
  const phase = listedPhase(item);
  if (phase === null) return null;
  return {
    environmentId: link.environmentId,
    threadId: item.threadId,
    projectTitle,
    threadTitle: item.title,
    phase,
    headline: headlineForPhase(phase),
    modelTitle: item.model,
    updatedAt: item.updatedAt,
    deepLink: buildAgentAwarenessDeepLink({
      environmentId: link.environmentId,
      threadId: item.threadId,
    }),
    ...(item.openPullRequestCount ? { openPullRequestCount: item.openPullRequestCount } : {}),
  };
}

const alreadyShownHere = (localEnvironmentId: EnvironmentId, item: OrchestratorMcpThreadListItem) =>
  isHomeAgentThreadId(item.threadId) ||
  (item.delegatedFrom?.environmentId === localEnvironmentId && item.pendingRequest === undefined);

// Linked environments answer peer calls with full rows; only an agent caller gets short ones.
const LinkedThreadList = Schema.Struct({
  ...OrchestratorMcpThreadListResult.fields,
  threads: Schema.Array(OrchestratorMcpThreadListItem),
});

const LinkedProjects = Schema.Struct({
  projects: Schema.Array(Schema.Struct({ id: ProjectId, title: Schema.String })),
});

const cardKey = ({ updatedAt: _updatedAt, ...state }: RelayAgentActivityState) =>
  JSON.stringify(state);

export function diffWatchedThreads(input: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly previous: ReadonlyMap<ThreadId, WatchedThreadState>;
  readonly changed: ReadonlyArray<{
    readonly threadId: ThreadId;
    readonly view: WatchedThreadView | null;
  }>;
  readonly watching: Pick<HomeSettings, "watches" | "watchAll">;
  readonly knownWatchKeys: ReadonlySet<ThreadId>;
  /** Threads created after this were seen from their start, so their first state is news. */
  readonly startedAtMs: number;
}): {
  readonly next: Map<ThreadId, WatchedThreadState>;
  readonly events: Array<HomeWatchEvent>;
} {
  const watches = new Map(
    input.watching.watches
      .filter((watch) => watch.environmentId === input.environmentId)
      .map((watch) => [watch.threadId, watch]),
  );
  const next = new Map(input.previous);
  const events: Array<HomeWatchEvent> = [];
  const report = (
    state: WatchedThreadState,
    kind: HomeWatchEvent["kind"],
    requestId?: RuntimeRequestId,
  ) =>
    events.push({
      environmentId: input.environmentId,
      environmentLabel: input.environmentLabel.slice(0, 200),
      threadId: state.threadId,
      title: state.title.slice(0, 300),
      kind,
      ...(requestId === undefined ? {} : { requestId }),
    });
  for (const { threadId, view } of input.changed) {
    const watch = watches.get(threadId);
    const seen = input.previous.get(threadId);
    if (view === null) {
      next.delete(threadId);
      const stillWatched = seen === undefined ? input.knownWatchKeys.has(threadId) : !seen.ended;
      if (watch !== undefined && stillWatched) {
        report(seen ?? { threadId, title: "", ...UNSEEN }, "ended");
      }
      continue;
    }
    if (view.internal) continue;
    if (!input.watching.watchAll && watch === undefined && !isHomeLaunchedThreadId(threadId)) {
      next.delete(threadId);
      continue;
    }
    const prior = seen ?? (view.createdAtMs > input.startedAtMs ? UNSEEN : undefined);
    const { attention } = view;
    const state: WatchedThreadState = {
      threadId,
      title: view.title,
      attention: attention?.key ?? null,
      completedRunId: view.completedRunId ?? prior?.completedRunId ?? null,
      ended: view.archived,
    };
    next.set(threadId, state);
    if (prior === undefined) {
      const archivedWhileDown =
        state.ended && watch !== undefined && input.knownWatchKeys.has(threadId);
      if (archivedWhileDown) report(state, "ended");
      continue;
    }
    if (state.ended) {
      if (!prior.ended && watch !== undefined) report(state, "ended");
      continue;
    }
    if (attention !== null && attention.key !== prior.attention) {
      report(state, attention.kind, attention.requestId);
    } else if (
      attention === null &&
      view.completedRunId !== null &&
      view.completedRunId !== prior.completedRunId
    ) {
      report(state, "completed");
    }
  }
  return { next, events };
}

/** Quotes the pending question or approval an event is about, as the thread asked it. */
export const withAsks = Effect.fn("HomeWatcher.withAsks")(function* <E>(
  events: ReadonlyArray<HomeWatchEvent>,
  readAsk: (threadId: ThreadId, requestId: RuntimeRequestId) => Effect.Effect<string | null, E>,
) {
  return yield* Effect.forEach(events, (event) =>
    event.requestId === undefined
      ? Effect.succeed(event)
      : readAsk(event.threadId, event.requestId).pipe(
          Effect.orElseSucceed(() => null),
          Effect.map((ask) => (ask === null || ask === "" ? event : { ...event, ask })),
        ),
  );
});

export const askFloor = Effect.fn("HomeWatcher.askFloor")(function* <E>(
  event: HomeWatchEvent,
  stillPending: (event: HomeWatchEvent) => Effect.Effect<boolean, E>,
  notifyMain: HomeService.HomeService["Service"]["notifyMain"],
  orchestratorStopped: Effect.Effect<void> = Effect.never,
) {
  const { requestId } = event;
  if (requestId === undefined || (event.kind !== "question" && event.kind !== "approval")) return;
  yield* Effect.timeoutOption(orchestratorStopped, Duration.minutes(3));
  if (!(yield* stillPending(event))) return;
  yield* notifyMain({
    kind: "ask",
    environmentId: event.environmentId,
    environmentLabel: event.environmentLabel,
    threadId: event.threadId,
    title: event.title,
    requestId,
    text: event.ask ?? (event.kind === "approval" ? "Needs an approval." : "Asks a question."),
  });
});

/** The notice Main gets once for a failed Orchestrator run, since the Orchestrator cannot report itself. */
export const orchestratorFailure = Effect.fn("HomeWatcher.orchestratorFailure")(function* <E>(
  shell: OrchestrationV2ThreadShell,
  readReply: (shell: OrchestrationV2ThreadShell) => Effect.Effect<string | null, E>,
) {
  const runId = shell.latestRunId;
  if (shell.archivedAt !== null || shell.deletedAt !== null) return null;
  if (runId === null || threadStatus(shell) !== "failed") return null;
  const error = shell.lastError?.trim() || null;
  const last =
    error === null
      ? yield* readReply(shell).pipe(
          Effect.map((reply) => (reply === null ? "" : ` Its last reply: ${reportPreview(reply)}`)),
          Effect.orElseSucceed(() => ""),
        )
      : ` Its last error: ${reportPreview(error)}`;
  return {
    kind: "failure",
    threadId: shell.id,
    runId,
    text: `The Orchestrator's run failed, so news of jobs may not reach you until it runs again.${last}`,
  } satisfies HomeService.MainNotice;
});

/** Asks and cards on the Orchestrator's own thread reach Main at once, since no one else can pass them on. */
export const orchestratorAsks = Effect.fn("HomeWatcher.orchestratorAsks")(function* (
  shell: OrchestrationV2ThreadShell,
  threads: Parameters<typeof readPendingAsks>[0],
) {
  if (shell.archivedAt !== null || shell.deletedAt !== null) return [];
  if (shell.pendingRuntimeRequest === null) return [];
  const pending = yield* readPendingAsks(threads, shell.id);
  return yield* Effect.forEach(pending, ({ requestId, kind }) =>
    readAsk(threads, shell.id, requestId).pipe(
      Effect.orElseSucceed(() => null),
      Effect.map(
        (ask) =>
          ({
            kind: "ask",
            threadId: shell.id,
            requestId,
            text: ask || (kind === "approval" ? "Needs an approval." : "Asks a question."),
          }) satisfies HomeService.MainNotice,
      ),
    ),
  );
});

/** Quotes a finished or failed thread's last reply, so Home needn't read the thread. */
export const withLatestReplies = Effect.fn("HomeWatcher.withLatestReplies")(function* <E>(
  events: ReadonlyArray<HomeWatchEvent>,
  readReply: (threadId: ThreadId) => Effect.Effect<string | null, E>,
) {
  return yield* Effect.forEach(events, (event) =>
    event.kind !== "completed" && event.kind !== "failed"
      ? Effect.succeed(event)
      : readReply(event.threadId).pipe(
          Effect.orElseSucceed(() => null),
          Effect.map((detail) => (detail === null ? event : { ...event, detail })),
        ),
  );
});

const LIVE_STATUSES: ReadonlySet<OrchestratorMcpThreadStatus> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

const READ_LIMITS: PeerMcpClient.PeerCallLimits = {
  runtimeMode: "approval-required",
  interactionMode: "default",
};

export function makeLinkedWatcher(input: {
  readonly peers: PeerMcpClient.PeerMcpClient["Service"];
  readonly links: Pick<PeerLinks.PeerLinks["Service"], "disabled" | "names">;
  readonly home: Pick<HomeService.HomeService["Service"], "report" | "notifyMain">;
  readonly homeOn: Effect.Effect<boolean>;
  readonly orchestratorOn: Effect.Effect<boolean>;
  readonly orchestratorStopped: Effect.Effect<void>;
  readonly activity: Pick<
    DirectAgentActivity.DirectAgentActivity["Service"],
    "publish" | "isEnabled"
  >;
  readonly localEnvironmentId: EnvironmentId;
  readonly startedAtMs: number;
  readonly fork: <E>(effect: Effect.Effect<void, E>) => Effect.Effect<void>;
}) {
  const { peers, links, home, homeOn, activity, startedAtMs } = input;
  const projectTitles = new Map<EnvironmentId, ReadonlyMap<ProjectId, string>>();
  const previous = new Map<EnvironmentId, ReadonlyMap<ThreadId, WatchedThreadState>>();
  const onCard = new Map<EnvironmentId, ReadonlyMap<ThreadId, string>>();
  const armed = new Set<EnvironmentId>();
  const failing = new Set<EnvironmentId>();
  const flooring = new Set<string>();
  const floorKey = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    requestId?: RuntimeRequestId,
  ) => `${environmentId}\u0000${threadId}\u0000${requestId}`;
  let armAll = true;

  const readReply = (environmentId: EnvironmentId, threadId: ThreadId, runId: RunId | null) =>
    runId === null
      ? Effect.succeed(null)
      : peers
          .call({
            environmentId,
            tool: "t3_thread_read",
            arguments: {
              threadId,
              limit: 1,
              maxCharsPerItem: 20_000,
              beforePosition: Number.MAX_SAFE_INTEGER,
            },
            limits: READ_LIMITS,
            success: OrchestratorMcpThreadReadResult,
          })
          .pipe(
            Effect.map(({ items }) => {
              const last = items.at(-1);
              return last?.type === "assistant_message" &&
                last.runId === runId &&
                last.text != null &&
                last.text.trim() !== ""
                ? reportPreview(last.text)
                : null;
            }),
          );

  // A secret or link card has no request to read by id, so its line in the thread speaks for it.
  const readLinkedCard = (environmentId: EnvironmentId, threadId: ThreadId, itemId: string) =>
    peers
      .call({
        environmentId,
        tool: "t3_thread_read",
        arguments: { threadId, limit: 20, beforePosition: Number.MAX_SAFE_INTEGER },
        limits: READ_LIMITS,
        success: OrchestratorMcpThreadReadResult,
      })
      .pipe(Effect.map(({ items }) => items.find((item) => item.itemId === itemId)?.text ?? null));

  // Approvals there are the user's to read, so only questions come with their text.
  const readLinkedAsk = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ) =>
    peers
      .call({
        environmentId,
        tool: "t3_pending_request",
        arguments: { action: "read", threadId, requestId },
        limits: READ_LIMITS,
        success: FleetRequestReadResult,
      })
      .pipe(
        Effect.map(askText),
        Effect.catchIf(
          (error) => error.code === "invalid_request",
          () => readLinkedCard(environmentId, threadId, requestId),
        ),
      );

  const listThere = (environmentId: EnvironmentId) =>
    peers.call({
      environmentId,
      tool: "t3_thread_list",
      arguments: { allProjects: true, settled: false, includeSubagents: false, limit: 100 },
      limits: READ_LIMITS,
      success: LinkedThreadList,
    });

  const listPending = (environmentId: EnvironmentId, threadId: ThreadId) =>
    peers.call({
      environmentId,
      tool: "t3_pending_request",
      arguments: { action: "list", threadId },
      limits: READ_LIMITS,
      success: FleetRequestsListResult,
    });

  // Asked again by id in the thread's pending list, since the last poll can be 30 seconds old; an
  // unreadable list tells Main nothing, and the next poll floors a request still waiting. A machine
  // too old to list them all reads a question by its id, and lets the shown request decide the rest:
  // a thread shows approvals before questions, so no request or a question shown means it is gone.
  const stillPendingThere = Effect.fnUntraced(function* (event: HomeWatchEvent) {
    if (!(yield* homeOn)) return false;
    const { environmentId, threadId, requestId } = event;
    if (links.disabled !== undefined) return false;
    const linked = yield* links.names.pipe(Effect.orElseSucceed(() => []));
    if (!linked.some((name) => name.environmentId === environmentId)) return false;
    const listedPending = yield* listPending(environmentId, threadId).pipe(Effect.option);
    if (Option.isNone(listedPending)) return false;
    const { pending } = listedPending.value;
    if (pending !== undefined) return pending.some((item) => item.requestId === requestId);
    const lastPolled = Effect.sync(
      () => previous.get(environmentId)?.get(threadId)?.attention === `request:${requestId}`,
    );
    const listed = (
      isPending: (shown: OrchestratorMcpThreadListItem["pendingRequest"]) => boolean,
    ) =>
      listThere(environmentId).pipe(
        Effect.map(({ threads }) =>
          isPending(threads.find((item) => item.threadId === threadId)?.pendingRequest),
        ),
        Effect.catch(() => lastPolled),
      );
    if (event.kind === "question") {
      return yield* peers
        .call({
          environmentId,
          tool: "t3_pending_request",
          arguments: { action: "read", threadId, requestId },
          limits: READ_LIMITS,
          success: FleetRequestReadResult,
        })
        .pipe(
          Effect.as(true),
          Effect.catch((error) =>
            error.code === "invalid_request"
              ? listed((shown) => shown?.requestId === requestId)
              : lastPolled,
          ),
        );
    }
    return yield* listed((shown) => shown?.kind === "approval");
  });

  const showOnCard = Effect.fnUntraced(function* (
    environmentId: EnvironmentId,
    states: ReadonlyArray<RelayAgentActivityState>,
  ) {
    const shown = onCard.get(environmentId) ?? new Map<ThreadId, string>();
    const next = new Map(states.map((state) => [state.threadId, cardKey(state)]));
    for (const state of states) {
      if (shown.get(state.threadId) !== next.get(state.threadId)) {
        yield* activity.publish({ threadId: state.threadId, state });
      }
    }
    for (const threadId of shown.keys()) {
      if (!next.has(threadId)) yield* activity.publish({ threadId, state: null });
    }
    if (next.size === 0) onCard.delete(environmentId);
    else onCard.set(environmentId, next);
  });

  const titlesFor = Effect.fnUntraced(function* (
    link: PeerLinkName,
    items: ReadonlyArray<OrchestratorMcpThreadListItem>,
  ) {
    const known = projectTitles.get(link.environmentId);
    if (known !== undefined && items.every((item) => known.has(item.projectId))) return known;
    const listed = yield* peers
      .call({
        environmentId: link.environmentId,
        tool: "t3_project_list",
        arguments: { limit: 100 },
        limits: READ_LIMITS,
        success: LinkedProjects,
      })
      .pipe(Effect.option);
    if (Option.isNone(listed)) return known ?? new Map<ProjectId, string>();
    const titles = new Map(listed.value.projects.map((project) => [project.id, project.title]));
    for (const item of items)
      if (!titles.has(item.projectId)) titles.set(item.projectId, link.label);
    projectTitles.set(link.environmentId, titles);
    return titles;
  });

  const check = Effect.fn("HomeWatcher.checkLinked")(function* (
    link: PeerLinkName,
    homeIsOn: boolean,
  ) {
    const { environmentId } = link;
    const listed = yield* listThere(environmentId);
    const shown = listed.threads.filter(
      (item) => !alreadyShownHere(input.localEnvironmentId, item),
    );
    const titles = yield* titlesFor(link, shown);
    yield* showOnCard(
      environmentId,
      shown.flatMap((item) => {
        const state = cardStateOfListItem(link, item, titles.get(item.projectId) ?? link.label);
        const endedBeforeStart =
          state !== null && isTerminalPhase(state) && Date.parse(state.updatedAt) < startedAtMs;
        return state === null || endedBeforeStart ? [] : [state];
      }),
    );
    if (!homeIsOn) return;
    const launched = listed.threads.filter((item) => isHomeLaunchedThreadId(item.threadId));
    const { next, events } = diffWatchedThreads({
      environmentId,
      environmentLabel: link.label,
      previous: previous.get(environmentId) ?? new Map(),
      changed: launched.map((item) => ({ threadId: item.threadId, view: viewOfListItem(item) })),
      watching: { watches: [], watchAll: false },
      knownWatchKeys: new Set(),
      startedAtMs,
    });
    const quoteAsks = (asks: ReadonlyArray<HomeWatchEvent>) =>
      withAsks(asks, (threadId, requestId) => readLinkedAsk(environmentId, threadId, requestId));
    // A listing shows one request per thread, so each poll lists everything a waiting thread waits
    // on. A machine too old to list approvals and cards lists its questions, plus the one shown.
    const floor = Effect.fn("HomeWatcher.floorLinkedAsks")(function* (
      items: ReadonlyArray<OrchestratorMcpThreadListItem>,
    ) {
      for (const { threadId, title, pendingRequest: shown } of items) {
        if (shown == null) continue;
        const { requestIds, pending } = yield* listPending(environmentId, threadId).pipe(
          Effect.orElseSucceed(() => ({ requestIds: [], pending: undefined })),
        );
        const kinds = new Map<RuntimeRequestId, HomeWatchEvent["kind"]>(
          pending === undefined
            ? [
                ...requestIds.map((requestId) => [requestId, "question"] as const),
                [shown.requestId, shown.kind],
              ]
            : pending.map(({ requestId, kind }) => [
                requestId,
                kind === "approval" ? "approval" : "question",
              ]),
        );
        const fresh = [...kinds].filter(
          ([requestId]) => !flooring.has(floorKey(environmentId, threadId, requestId)),
        );
        const asks = yield* quoteAsks(
          fresh.map(([requestId, kind]) => ({
            environmentId,
            environmentLabel: link.label.slice(0, 200),
            threadId,
            title: title.slice(0, 300),
            kind,
            requestId,
          })),
        );
        for (const event of asks) {
          const key = floorKey(environmentId, threadId, event.requestId);
          flooring.add(key);
          yield* input.fork(
            askFloor(event, stillPendingThere, home.notifyMain, input.orchestratorStopped).pipe(
              Effect.ensuring(Effect.sync(() => flooring.delete(key))),
            ),
          );
        }
      }
    });
    if (yield* input.orchestratorOn) yield* floor(launched);
    if (events.length > 0) {
      const runIds = new Map(launched.map((item) => [item.threadId, item.latestRunId]));
      const withReplies = yield* withLatestReplies(events, (threadId) =>
        readReply(environmentId, threadId, runIds.get(threadId) ?? null),
      );
      yield* home.report({ events: yield* quoteAsks(withReplies) });
    }
    previous.set(environmentId, next);
    // A waiting request keeps the machine polled, so a floor a failed recheck dropped comes back.
    if (!launched.some((item) => LIVE_STATUSES.has(item.status) || item.pendingRequest != null))
      armed.delete(environmentId);
  });

  const checkOrLog = Effect.fn("HomeWatcher.checkLinkedOrLog")(function* (
    link: PeerLinkName,
    homeIsOn: boolean,
  ) {
    const exit = yield* Effect.exit(check(link, homeIsOn));
    if (Exit.isSuccess(exit)) {
      failing.delete(link.environmentId);
      return;
    }
    if (failing.has(link.environmentId)) return;
    failing.add(link.environmentId);
    yield* Effect.logWarning("Could not list the threads in a linked environment", {
      environmentId: link.environmentId,
      cause: exit.cause,
    });
  });

  const poll = Effect.gen(function* () {
    // A managed policy can still turn linked environments off.
    const names = links.disabled === undefined ? yield* links.names : [];
    const linked = new Set(names.map((name) => name.environmentId));
    yield* Effect.forEach(
      [...onCard.keys()].filter((environmentId) => !linked.has(environmentId)),
      (environmentId) => showOnCard(environmentId, []),
      { discard: true },
    );
    if (links.disabled !== undefined) return;
    if (armAll) {
      armAll = false;
      for (const name of names) armed.add(name.environmentId);
    }
    const homeIsOn = yield* homeOn;
    const cardListsEveryLink = yield* activity.isEnabled;
    yield* Effect.forEach(
      names.filter((name) => cardListsEveryLink || (homeIsOn && armed.has(name.environmentId))),
      (link) => checkOrLog(link, homeIsOn),
      { concurrency: "unbounded", discard: true },
    );
  }).pipe(Effect.withSpan("HomeWatcher.pollLinked"));

  return {
    homeMayHaveLaunched: Effect.sync(() => {
      armAll = true;
    }),
    poll,
  };
}

/** The threads here whose news goes to Home: the ones it launched or watches. */
export function reportedThreadIds(
  home: Pick<HomeSettings, "watches" | "watchAll">,
  environmentId: EnvironmentId,
  threadIds: ReadonlyArray<ThreadId>,
): Array<ThreadId> {
  const watched = new Set(
    home.watches
      .filter((watch) => watch.environmentId === environmentId)
      .map((watch) => watch.threadId),
  );
  return threadIds.filter(
    (threadId) =>
      !isHomeAgentThreadId(threadId) &&
      (home.watchAll || watched.has(threadId) || isHomeLaunchedThreadId(threadId)),
  );
}

const orchestratorRuns = (home: HomeSettings) =>
  home.threadId !== null && home.orchestratorThreadId !== null;

/** Thread changes gather this long before Home is woken with all of them. */
const BATCH_WINDOW = Duration.millis(1_500);
const LINKED_POLL_INTERVAL = Duration.seconds(30);

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const settings = yield* ServerSettings.ServerSettingsService;
    const home = yield* HomeService.HomeService;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const environmentId = yield* environment.getEnvironmentId;
    const startedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
    const scope = yield* Effect.scope;
    const fork = <E>(effect: Effect.Effect<void, E>) =>
      effect.pipe(
        Effect.catchCause((cause) => Effect.logWarning("Home ask floor failed", cause)),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
    const orchestratorStopped = yield* Latch.make();
    const linked = makeLinkedWatcher({
      orchestratorStopped: orchestratorStopped.await,
      peers: yield* PeerMcpClient.PeerMcpClient,
      links: yield* PeerLinks.PeerLinks,
      home,
      homeOn: settings.getSettings.pipe(
        Effect.map((current) => current.home.threadId !== null),
        Effect.orElseSucceed(() => false),
      ),
      orchestratorOn: settings.getSettings.pipe(
        Effect.map(({ home: current }) => orchestratorRuns(current)),
        Effect.orElseSucceed(() => false),
      ),
      activity: yield* DirectAgentActivity.DirectAgentActivity,
      localEnvironmentId: environmentId,
      startedAtMs,
      fork,
    });

    const stillPendingHere = Effect.fn("HomeWatcher.stillPendingHere")(function* (
      event: HomeWatchEvent,
    ) {
      const current = yield* settings.getSettings.pipe(Effect.map((value) => value.home));
      if (current.threadId === null) return false;
      if (reportedThreadIds(current, environmentId, [event.threadId]).length === 0) return false;
      const asks = yield* readPendingAsks(threads, event.threadId);
      return asks.some((ask) => ask.requestId === event.requestId);
    });
    // A shell names one pending request, so each is read here, and floored once while its timer runs.
    const flooring = new Set<string>();
    const floorPendingAsks = Effect.fn("HomeWatcher.floorPendingAsks")(function* (
      current: HomeSettings,
      shells: ReadonlyArray<OrchestrationV2ThreadShell>,
    ) {
      if (!orchestratorRuns(current)) return;
      const reported = new Set(
        reportedThreadIds(
          current,
          environmentId,
          shells.map((shell) => shell.id),
        ),
      );
      const waiting = shells.filter((shell) => {
        const view = viewOfShell(shell);
        return (
          view !== null &&
          !view.internal &&
          !view.archived &&
          reported.has(shell.id) &&
          shell.pendingRuntimeRequest !== null
        );
      });
      if (waiting.length === 0) return;
      const { label } = yield* environment.getDescriptor;
      for (const shell of waiting) {
        for (const { requestId, kind } of yield* readPendingAsks(threads, shell.id)) {
          const key = `${shell.id}\u0000${requestId}`;
          if (flooring.has(key)) continue;
          flooring.add(key);
          const ask = yield* readAsk(threads, shell.id, requestId).pipe(
            Effect.orElseSucceed(() => null),
          );
          const event: HomeWatchEvent = {
            environmentId,
            environmentLabel: label.slice(0, 200),
            threadId: shell.id,
            title: shell.title.slice(0, 300),
            kind: kind === "approval" ? "approval" : "question",
            requestId,
            ...(ask === null ? {} : { ask }),
          };
          yield* fork(
            askFloor(event, stillPendingHere, home.notifyMain, orchestratorStopped.await).pipe(
              Effect.ensuring(Effect.sync(() => flooring.delete(key))),
            ),
          );
        }
      }
    });

    // Watches that exist at start-up only set a baseline.
    const startup = yield* settings.getSettings.pipe(
      Effect.map((current) => current.home),
      Effect.orElseSucceed(() => null),
    );
    const knownWatchKeys = new Set(startup?.watches.map((watch) => watch.threadId) ?? []);
    let previous: ReadonlyMap<ThreadId, WatchedThreadState> = new Map();

    const tellMainOfOrchestrator = Effect.fn("HomeWatcher.tellMainOfOrchestrator")(
      function* (shell: OrchestrationV2ThreadShell) {
        const failure = yield* orchestratorFailure(shell, (failed) =>
          readLatestReply(threads, failed),
        );
        const asks = yield* orchestratorAsks(shell, threads);
        yield* Effect.forEach(
          failure === null ? asks : [failure, ...asks],
          (notice) => home.notifyMain(notice),
          {
            discard: true,
          },
        );
      },
      Effect.catchCause((cause) =>
        Effect.logWarning("Main could not be told of the Orchestrator", cause),
      ),
    );

    const evaluate = Effect.fn("HomeWatcher.evaluate")(function* (
      threadIds: ReadonlySet<ThreadId>,
    ) {
      const current = yield* settings.getSettings.pipe(Effect.map((value) => value.home));
      if ([...threadIds].some((id) => isHomeThreadId(id) && id !== current.threadId)) {
        yield* home.archiveFormerHomes;
      }
      if (current.threadId === null) {
        previous = new Map();
        return;
      }
      const launcher = (id: ThreadId | null) => id !== null && threadIds.has(id);
      if (launcher(current.threadId) || launcher(current.orchestratorThreadId)) {
        yield* linked.homeMayHaveLaunched;
      }
      if (launcher(current.threadId)) {
        yield* home.reconcileResults.pipe(
          Effect.catchCause((cause) => Effect.logWarning("Home result reconcile failed", cause)),
        );
      }
      if (launcher(current.orchestratorThreadId)) {
        yield* home.dropGoneOrchestrator.pipe(
          Effect.catchCause((cause) => Effect.logWarning("Home Orchestrator check failed", cause)),
        );
      }
      const shells = yield* Effect.forEach([...threadIds], (threadId) =>
        threads.getThreadShell(threadId).pipe(Effect.map((shell) => ({ threadId, shell }))),
      );
      const orchestratorShell = shells.find(
        ({ threadId }) => threadId === current.orchestratorThreadId,
      )?.shell;
      if (orchestratorShell != null) yield* tellMainOfOrchestrator(orchestratorShell);
      const { label } = yield* environment.getDescriptor;
      const { next, events } = diffWatchedThreads({
        environmentId,
        environmentLabel: label,
        previous,
        changed: shells.map(({ threadId, shell }) => ({ threadId, view: viewOfShell(shell) })),
        watching: current,
        knownWatchKeys,
        startedAtMs,
      });
      yield* floorPendingAsks(
        current,
        shells.flatMap(({ shell }) => (shell === null ? [] : [shell])),
      ).pipe(Effect.catchCause((cause) => Effect.logWarning("Home ask floor failed", cause)));
      // A failed report leaves the last state, so the next change retries it.
      if (events.length > 0) {
        const readReply = (threadId: ThreadId) => {
          const shell = shells.find((entry) => entry.threadId === threadId)?.shell;
          return shell == null
            ? Effect.succeed(null)
            : readLatestReply(threads, shell, true).pipe(
                Effect.map((reply) => (reply === null ? null : reportPreview(reply))),
              );
        };
        const withReplies = yield* withLatestReplies(events, readReply);
        yield* home.report({
          events: yield* withAsks(withReplies, (threadId, requestId) =>
            readAsk(threads, threadId, requestId),
          ),
        });
      }
      previous = next;
    });

    const floorReportedAsks = Effect.gen(function* () {
      const current = yield* settings.getSettings.pipe(Effect.map((value) => value.home));
      const listed = yield* threads.listProjectThreads({ includeSubagents: false });
      const threadIds = reportedThreadIds(
        current,
        environmentId,
        listed.map((thread) => thread.id),
      );
      if (threadIds.length === 0) return;
      const { threads: shells } = yield* threads.getShellSnapshot({ threadIds });
      yield* floorPendingAsks(current, shells);
    });
    // Floor timers live only in memory, and a floor that fired while Home was off told no one,
    // so asks already waiting get timers whenever the Orchestrator comes on.
    const floorWaitingAsks = Effect.gen(function* () {
      const current = yield* settings.getSettings.pipe(Effect.map((value) => value.home));
      if (current.threadId === null || current.orchestratorThreadId === null) return;
      const orchestratorShell = yield* threads
        .getThreadShell(current.orchestratorThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (orchestratorShell !== null) yield* tellMainOfOrchestrator(orchestratorShell);
      yield* floorReportedAsks;
    });
    // A thread already waiting when it is first watched changes no further, so a new watch
    // floors its asks too.
    const watchSet = (current: HomeSettings) =>
      orchestratorRuns(current)
        ? JSON.stringify([
            current.watchAll,
            reportedThreadIds(
              current,
              environmentId,
              current.watches.map((watch) => watch.threadId),
            ).toSorted(),
          ])
        : null;
    const watchesChange = Stream.concat(
      Stream.fromEffect(settings.getSettings.pipe(Effect.orElseSucceed(() => null))),
      yield* settings.subscribeChanges,
    ).pipe(
      Stream.map((current) => (current === null ? null : watchSet(current.home))),
      Stream.changes,
      Stream.zipWithPrevious,
    );

    const homeThreadsChange = Stream.concat(
      Stream.fromEffect(settings.getSettings.pipe(Effect.orElseSucceed(() => null))),
      yield* settings.subscribeChanges,
    ).pipe(
      Stream.map((current) =>
        current === null ? null : [current.home.threadId, current.home.orchestratorThreadId].join(),
      ),
      Stream.changes,
    );
    const mirrorCustomMode = home.mirrorCustomMode.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Home custom mode mirror failed", cause)),
    );

    yield* home.archiveFormerHomes.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Home start-up archive pass failed", cause)),
    );
    // Start-up watches whose threads ended while the server was down end now.
    yield* evaluate(knownWatchKeys).pipe(
      Effect.catchCause((cause) => Effect.logWarning("Home start-up watch pass failed", cause)),
    );
    yield* home.dropGoneOrchestrator.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Home start-up Orchestrator check failed", cause),
      ),
    );
    yield* forkParked(
      home.recoverAfterRestart.pipe(
        Effect.catchCause((cause) => Effect.logWarning("Home restart recovery failed", cause)),
      ),
    );
    yield* watchesChange.pipe(
      Stream.runForEach(([before, watched]) => {
        if (watched === null) return orchestratorStopped.open;
        const comesOn = Option.isNone(before) || before.value === null;
        return (
          comesOn
            ? orchestratorStopped.close.pipe(
                Effect.andThen(linked.homeMayHaveLaunched),
                Effect.andThen(floorWaitingAsks),
              )
            : floorReportedAsks
        ).pipe(
          Effect.catchCause((cause) => Effect.logWarning("Home waiting ask floor failed", cause)),
        );
      }),
      Effect.forkScoped,
    );
    yield* homeThreadsChange.pipe(
      Stream.runForEach(() => mirrorCustomMode),
      Effect.forkScoped,
    );
    yield* orchestrator.streamDomainEvents.pipe(
      Stream.tap((event) =>
        event.type === "thread.custom-mode-updated" ? mirrorCustomMode : Effect.void,
      ),
      Stream.map((event) => event.threadId),
      Stream.groupedWithin(1_024, BATCH_WINDOW),
      Stream.runForEach((batch) =>
        evaluate(new Set(batch)).pipe(
          Effect.catchCause((cause) => Effect.logWarning("Home watch pass failed", cause)),
        ),
      ),
      Effect.catchCause((cause) => Effect.logWarning("Home watch stream failed", cause)),
      Effect.forkScoped,
    );
    yield* linked.poll.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Home linked watch pass failed", cause)),
      Effect.repeat(Schedule.spaced(LINKED_POLL_INTERVAL)),
      Effect.forkScoped,
    );
  }),
);
