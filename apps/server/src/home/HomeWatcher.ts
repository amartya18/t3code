import {
  type EnvironmentId,
  type HomeSettings,
  FleetRequestReadResult,
  type HomeWatchEvent,
  isHomeLaunchedThreadId,
  isHomeAgentThreadId,
  type OrchestrationV2ThreadShell,
  type OrchestratorMcpThreadListItem,
  OrchestratorMcpThreadListResult,
  type OrchestratorMcpThreadStatus,
  OrchestratorMcpThreadReadResult,
  type PeerLinkName,
  ProjectId,
  type RunId,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts";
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
import * as ServerSettings from "../serverSettings.ts";
import {
  attentionFrom,
  attentionOf,
  readLatestReply,
  readPendingRequest,
  replyPreview,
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
  readonly raised?: boolean | undefined;
}

const UNSEEN = {
  attention: null,
  completedRunId: null,
  ended: false,
  raised: false,
};

export function viewOfShell(shell: OrchestrationV2ThreadShell | null): WatchedThreadView | null {
  if (shell === null || shell.deletedAt !== null) return null;
  return {
    threadId: shell.id,
    title: shell.title,
    createdAtMs: DateTime.toEpochMillis(shell.createdAt),
    internal: isHomeAgentThreadId(shell.id) || shell.lineage.relationshipToParent === "subagent",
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
  readonly watching: Pick<HomeSettings, "watches" | "watchAll" | "orchestratorThreadId">;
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
    request?: OrchestratorMcpThreadListItem["pendingRequest"],
  ) =>
    events.push({
      environmentId: input.environmentId,
      environmentLabel: input.environmentLabel.slice(0, 200),
      threadId: state.threadId,
      title: state.title.slice(0, 300),
      kind,
      ...request,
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
    const coordinator = threadId === input.watching.orchestratorThreadId;
    if (view.internal && !coordinator) continue;
    const watched =
      input.watching.watchAll || watch !== undefined || isHomeLaunchedThreadId(threadId);
    if (coordinator ? !view.attention?.request : !watched) {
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
      raised: prior?.attention === attention?.key && prior?.raised,
    };
    next.set(threadId, state);
    if (prior === undefined) {
      const archivedWhileDown =
        state.ended && watch !== undefined && input.knownWatchKeys.has(threadId);
      if (archivedWhileDown) report(state, "ended");
      if (!state.ended && attention?.request && attention.request.blocking !== false)
        report(state, attention.kind, attention.request);
      continue;
    }
    if (state.ended) {
      if (!prior.ended && watch !== undefined) report(state, "ended");
      continue;
    }
    if (attention !== null && attention.key !== prior.attention) {
      report(state, attention.kind, attention.request);
    } else if (view.completedRunId !== null && view.completedRunId !== prior.completedRunId) {
      report(state, "completed");
    }
  }
  return { next, events };
}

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
  readonly home: Pick<
    HomeService.HomeService["Service"],
    "report" | "notifyMain" | "orchestratorThreadId"
  >;
  readonly homeOn: Effect.Effect<boolean>;
  readonly activity: Pick<
    DirectAgentActivity.DirectAgentActivity["Service"],
    "publish" | "isEnabled"
  >;
  readonly localEnvironmentId: EnvironmentId;
  readonly startedAtMs: number;
}) {
  const { peers, links, home, homeOn, activity, startedAtMs } = input;
  const projectTitles = new Map<EnvironmentId, ReadonlyMap<ProjectId, string>>();
  const previous = new Map<EnvironmentId, ReadonlyMap<ThreadId, WatchedThreadState>>();
  const onCard = new Map<EnvironmentId, ReadonlyMap<ThreadId, string>>();
  const armed = new Set<EnvironmentId>();
  const failing = new Set<EnvironmentId>();
  let armAll = true;

  const linkedQuestion = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ) =>
    peers.call({
      environmentId,
      tool: "t3_pending_request",
      arguments: { action: "read", threadId, requestId },
      limits: READ_LIMITS,
      success: FleetRequestReadResult,
    });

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
              maxCharsPerItem: 1_000,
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
                ? replyPreview(last.text)
                : null;
            }),
          );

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
    const listed = yield* peers.call({
      environmentId,
      tool: "t3_thread_list",
      arguments: { allProjects: true, settled: false, includeSubagents: false, limit: 100 },
      limits: READ_LIMITS,
      success: OrchestratorMcpThreadListResult,
    });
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
    const prior = previous.get(environmentId);
    const { next, events } = diffWatchedThreads({
      environmentId,
      environmentLabel: link.label,
      previous: prior ?? new Map(),
      changed: launched.map((item) => ({ threadId: item.threadId, view: viewOfListItem(item) })),
      watching: { watches: [], watchAll: false, orchestratorThreadId: null },
      knownWatchKeys: new Set(),
      startedAtMs,
    });
    if (events.length > 0) {
      const runIds = new Map(launched.map((item) => [item.threadId, item.latestRunId]));
      const replies = yield* withLatestReplies(events, (threadId) =>
        readReply(environmentId, threadId, runIds.get(threadId) ?? null),
      );
      const reports = yield* Effect.forEach(replies, (event) =>
        event.kind !== "question" || event.userOnly || !event.requestId
          ? Effect.succeed(event)
          : linkedQuestion(environmentId, event.threadId, event.requestId).pipe(
              Effect.map((request) => ({ ...event, request })),
              Effect.orElseSucceed(() => event),
            ),
      );
      yield* home.report({ events: reports });
    }
    previous.set(environmentId, next);
    // The next successful poll confirms a linked request is still blocking.
    for (const item of launched) {
      const request = item.pendingRequest;
      if (
        !request ||
        request.blocking === false ||
        prior?.get(item.threadId)?.attention !== `request:${request.requestId}`
      )
        continue;
      const state = next.get(item.threadId);
      if (!state || state.raised) continue;
      yield* home.notifyMain(yield* home.orchestratorThreadId, {
        sourceEnvironmentId: environmentId,
        threadId: item.threadId,
        title: item.title,
        requestId: request.requestId,
        message:
          request.kind === "approval" || request.userOnly
            ? "Open the linked thread to review the request."
            : yield* linkedQuestion(environmentId, item.threadId, request.requestId).pipe(
                Effect.map(HomeService.requestText),
                Effect.orElseSucceed(() => "Open the linked thread to review the question."),
              ),
        why: "This linked thread is still waiting.",
      });
      next.set(item.threadId, { ...state, raised: true });
    }
    if (!launched.some((item) => item.pendingRequest || LIVE_STATUSES.has(item.status)))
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

/** Thread changes gather this long before Home is woken with all of them. */
const BATCH_WINDOW = Duration.millis(1_500);
const WATCH_INTERVAL = Duration.seconds(30);

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const settings = yield* ServerSettings.ServerSettingsService;
    const home = yield* HomeService.HomeService;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const environmentId = yield* environment.getEnvironmentId;
    const startedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
    const linked = makeLinkedWatcher({
      peers: yield* PeerMcpClient.PeerMcpClient,
      links: yield* PeerLinks.PeerLinks,
      home,
      homeOn: settings.getSettings.pipe(
        Effect.map((current) => current.home.threadId !== null),
        Effect.orElseSucceed(() => false),
      ),
      activity: yield* DirectAgentActivity.DirectAgentActivity,
      localEnvironmentId: environmentId,
      startedAtMs,
    });

    const scope = yield* Effect.scope;
    const startup = yield* settings.getSettings.pipe(
      Effect.map((current) => current.home),
      Effect.orElseSucceed(() => null),
    );
    const knownWatchKeys = new Set(startup?.watches.map((watch) => watch.threadId) ?? []);
    let previous: ReadonlyMap<ThreadId, WatchedThreadState> = new Map();

    const evaluate = Effect.fn("HomeWatcher.evaluate")(function* (
      threadIds: ReadonlySet<ThreadId>,
    ) {
      const current = yield* settings.getSettings.pipe(Effect.map((value) => value.home));
      if (
        [...threadIds].some(
          (id) =>
            isHomeAgentThreadId(id) &&
            id !== current.threadId &&
            id !== current.orchestratorThreadId,
        )
      ) {
        yield* home.archiveFormerHomes;
      }
      if (current.threadId === null) {
        previous = new Map();
        return;
      }
      if (
        threadIds.has(current.threadId) ||
        (current.orchestratorThreadId && threadIds.has(current.orchestratorThreadId))
      )
        yield* linked.homeMayHaveLaunched;
      const shells = yield* Effect.forEach([...threadIds], (threadId) =>
        threads.getThreadShell(threadId).pipe(Effect.map((shell) => ({ threadId, shell }))),
      );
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
      // A failed report leaves the last state, so the next change retries it.
      if (events.length > 0) {
        const readReply = (threadId: ThreadId) => {
          const shell = shells.find((entry) => entry.threadId === threadId)?.shell;
          return shell == null ? Effect.succeed(null) : readLatestReply(threads, shell);
        };
        const replies = yield* withLatestReplies(events, readReply);
        const reports = yield* Effect.forEach(replies, (event) =>
          !event.requestId || event.userOnly
            ? Effect.succeed(event)
            : readPendingRequest(threads, event.threadId, event.requestId).pipe(
                Effect.map((request) => (request ? { ...event, request } : event)),
                Effect.orElseSucceed(() => event),
              ),
        );
        for (const event of reports) {
          if (!event.requestId || event.blocking === false || !current.orchestratorThreadId)
            continue;
          yield* home
            .notifyMain(current.orchestratorThreadId, {
              threadId: event.threadId,
              requestId: event.requestId,
              title: event.title,
              why: "This thread is still waiting for an answer.",
            })
            .pipe(
              Effect.delay(WATCH_INTERVAL),
              Effect.catch((error) => Effect.logDebug("Home request fallback skipped", error)),
              Effect.forkIn(scope),
            );
        }
        yield* home.report({ events: reports });
      }
      previous = next;
    });

    const restore = Effect.gen(function* () {
      if (!startup?.threadId) return yield* home.archiveFormerHomes;
      const main = yield* threads.getThreadShell(startup.threadId);
      if (!main || main.deletedAt !== null || main.archivedAt !== null)
        return yield* home.archiveFormerHomes;
      yield* home
        .enable({ modelSelection: main.modelSelection })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Home could not restore the Orchestrator", error),
          ),
        );
      if (startup.orchestratorThreadId) knownWatchKeys.add(startup.orchestratorThreadId);
      for (const shell of yield* threads.listActiveShellIndex()) {
        if (shell.mayBeLive && (startup.watchAll || isHomeLaunchedThreadId(shell.id)))
          knownWatchKeys.add(shell.id);
      }
      yield* evaluate(knownWatchKeys);
    });
    yield* restore.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Home start-up watch pass failed", cause)),
    );
    yield* orchestrator.streamDomainEvents.pipe(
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
      Effect.repeat(Schedule.spaced(WATCH_INTERVAL)),
      Effect.forkScoped,
    );
  }),
);
