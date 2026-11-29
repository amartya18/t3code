/**
 * Wakes Home when threads it watches change. Threads on its own environment
 * are followed through the orchestrator's events. Threads Home launched in
 * linked environments are polled over the link while one is still open.
 */
import {
  DEFAULT_HOME_SETTINGS,
  type EnvironmentId,
  type HomeSettings,
  type HomeWatchEvent,
  isHomeLaunchedThreadId,
  isHomeThreadId,
  type OrchestrationV2ThreadShell,
  type OrchestratorMcpThreadListItem,
  OrchestratorMcpThreadListResult,
  type OrchestratorMcpThreadStatus,
  OrchestratorMcpThreadReadResult,
  type PeerLinkName,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { listedThreadStatus } from "../mcp/OrchestratorMcpService.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ServerSettings from "../serverSettings.ts";
import { attentionFrom, attentionOf, readLatestReply, replyPreview } from "./agentStatus.ts";
import * as HomeService from "./HomeService.ts";

/** A watched thread as the diff sees it, from a local shell or a linked environment's list. */
export interface WatchedThreadView {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly createdAtMs: number;
  /** Home, an older Home, or a subagent: never wakes Home. */
  readonly internal: boolean;
  readonly attention: ReturnType<typeof attentionFrom>;
  /** The latest run, while the thread is completed. */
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

/** null when the thread is gone. */
export function viewOfShell(shell: OrchestrationV2ThreadShell | null): WatchedThreadView | null {
  if (shell === null || shell.deletedAt !== null) return null;
  return {
    threadId: shell.id,
    title: shell.title,
    createdAtMs: DateTime.toEpochMillis(shell.createdAt),
    internal: isHomeThreadId(shell.id) || shell.lineage.relationshipToParent === "subagent",
    attention: attentionOf(shell),
    completedRunId: listedThreadStatus(shell) === "completed" ? shell.latestRunId : null,
    archived: shell.archivedAt !== null,
  };
}

function viewOfListItem(item: OrchestratorMcpThreadListItem): WatchedThreadView {
  return {
    threadId: item.threadId,
    title: item.title,
    createdAtMs: Date.parse(item.createdAt),
    internal: isHomeThreadId(item.threadId) || item.relationshipToParent === "subagent",
    attention: attentionFrom(item),
    completedRunId: item.status === "completed" ? item.latestRunId : null,
    archived: false,
  };
}

export function diffWatchedThreads(input: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly previous: ReadonlyMap<ThreadId, WatchedThreadState>;
  readonly changed: ReadonlyArray<{
    readonly threadId: ThreadId;
    readonly view: WatchedThreadView | null;
  }>;
  readonly home: HomeSettings;
  readonly knownWatchKeys: ReadonlySet<ThreadId>;
  /** Threads created after this were seen from their start, so their first state is news. */
  readonly startedAtMs: number;
}): {
  readonly next: Map<ThreadId, WatchedThreadState>;
  readonly events: Array<HomeWatchEvent>;
} {
  const watches = new Map(
    input.home.watches
      .filter((watch) => watch.environmentId === input.environmentId)
      .map((watch) => [watch.threadId, watch]),
  );
  const next = new Map(input.previous);
  const events: Array<HomeWatchEvent> = [];
  const report = (state: WatchedThreadState, kind: HomeWatchEvent["kind"]) =>
    events.push({
      environmentId: input.environmentId,
      environmentLabel: input.environmentLabel.slice(0, 200),
      threadId: state.threadId,
      title: state.title.slice(0, 300),
      kind,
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
    if (!input.home.watchAll && watch === undefined && !isHomeLaunchedThreadId(threadId)) {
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
      report(state, attention.kind);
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
          // The quote is a convenience; the event still goes out without it.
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

/** The poll only reads, so it asks with the narrowest limits. */
const READ_LIMITS: PeerMcpClient.PeerCallLimits = {
  runtimeMode: "approval-required",
  interactionMode: "default",
};

/**
 * Follows the threads Home launched in linked environments. `arm` marks every
 * linked environment for the next `poll`; an environment stays armed until a
 * poll finds none of Home's threads there still open.
 */
export function makeLinkedWatcher(input: {
  readonly peers: PeerMcpClient.PeerMcpClient["Service"];
  readonly links: Pick<PeerLinks.PeerLinks["Service"], "enabled" | "names">;
  readonly home: Pick<HomeService.HomeService["Service"], "report">;
  readonly startedAtMs: number;
}) {
  const { peers, links, home, startedAtMs } = input;
  const previous = new Map<EnvironmentId, ReadonlyMap<ThreadId, WatchedThreadState>>();
  const armed = new Set<EnvironmentId>();
  // Environments whose last check failed, so an outage is logged once.
  const failing = new Set<EnvironmentId>();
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

  const check = Effect.fn("HomeWatcher.checkLinked")(function* (link: PeerLinkName) {
    const { environmentId } = link;
    const listed = yield* peers.call({
      environmentId,
      tool: "t3_thread_list",
      arguments: { allProjects: true, settled: false, includeSubagents: false, limit: 100 },
      limits: READ_LIMITS,
      success: OrchestratorMcpThreadListResult,
    });
    const launched = listed.threads.filter((item) => isHomeLaunchedThreadId(item.threadId));
    const { next, events } = diffWatchedThreads({
      environmentId,
      environmentLabel: link.label,
      previous: previous.get(environmentId) ?? new Map(),
      changed: launched.map((item) => ({ threadId: item.threadId, view: viewOfListItem(item) })),
      // Only Home's own launches are followed there, whatever its watches say.
      home: DEFAULT_HOME_SETTINGS,
      knownWatchKeys: new Set(),
      startedAtMs,
    });
    if (events.length > 0) {
      const runIds = new Map(launched.map((item) => [item.threadId, item.latestRunId]));
      yield* home.report({
        events: yield* withLatestReplies(events, (threadId) =>
          readReply(environmentId, threadId, runIds.get(threadId) ?? null),
        ),
      });
    }
    previous.set(environmentId, next);
    if (!launched.some((item) => LIVE_STATUSES.has(item.status))) armed.delete(environmentId);
  });

  const checkOrLog = Effect.fn("HomeWatcher.checkLinkedOrLog")(function* (link: PeerLinkName) {
    const exit = yield* Effect.exit(check(link));
    if (Exit.isSuccess(exit)) {
      failing.delete(link.environmentId);
      return;
    }
    if (failing.has(link.environmentId)) return;
    failing.add(link.environmentId);
    yield* Effect.logWarning("Home could not check its threads in a linked environment", {
      environmentId: link.environmentId,
      cause: exit.cause,
    });
  });

  const poll = Effect.gen(function* () {
    if (!(yield* links.enabled)) return;
    const names = yield* links.names;
    if (armAll) {
      armAll = false;
      for (const name of names) armed.add(name.environmentId);
    }
    yield* Effect.forEach(
      names.filter((name) => armed.has(name.environmentId)),
      checkOrLog,
      { concurrency: "unbounded", discard: true },
    );
  }).pipe(Effect.withSpan("HomeWatcher.pollLinked"));

  return {
    arm: Effect.sync(() => {
      armAll = true;
    }),
    poll,
  };
}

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
    const linked = makeLinkedWatcher({
      peers: yield* PeerMcpClient.PeerMcpClient,
      links: yield* PeerLinks.PeerLinks,
      home,
      startedAtMs,
    });

    // Watches that exist at start-up only set a baseline.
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
      if ([...threadIds].some((id) => isHomeThreadId(id) && id !== current.threadId)) {
        yield* home.archiveFormerHomes;
      }
      if (current.threadId === null) {
        previous = new Map();
        return;
      }
      // Home may have just launched a thread in a linked environment.
      if (threadIds.has(current.threadId)) yield* linked.arm;
      const shells = yield* Effect.forEach([...threadIds], (threadId) =>
        threads.getThreadShell(threadId).pipe(Effect.map((shell) => ({ threadId, shell }))),
      );
      const { label } = yield* environment.getDescriptor;
      const { next, events } = diffWatchedThreads({
        environmentId,
        environmentLabel: label,
        previous,
        changed: shells.map(({ threadId, shell }) => ({ threadId, view: viewOfShell(shell) })),
        home: current,
        knownWatchKeys,
        startedAtMs,
      });
      // A failed report leaves the last state, so the next change retries it.
      if (events.length > 0) {
        const readReply = (threadId: ThreadId) => {
          const shell = shells.find((entry) => entry.threadId === threadId)?.shell;
          return shell == null ? Effect.succeed(null) : readLatestReply(threads, shell);
        };
        yield* home.report({ events: yield* withLatestReplies(events, readReply) });
      }
      previous = next;
    });

    yield* home.archiveFormerHomes.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Home start-up archive pass failed", cause)),
    );
    // Start-up watches whose threads ended while the server was down end now.
    yield* evaluate(knownWatchKeys).pipe(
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
    yield* settings.getSettings.pipe(
      Effect.flatMap(({ home }) => (home.threadId === null ? Effect.void : linked.poll)),
      Effect.catchCause((cause) => Effect.logWarning("Home linked watch pass failed", cause)),
      Effect.repeat(Schedule.spaced(LINKED_POLL_INTERVAL)),
      Effect.forkScoped,
    );
  }),
);
