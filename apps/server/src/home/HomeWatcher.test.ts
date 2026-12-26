import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { HomeUnavailableError, type HomeWatchEvent } from "@t3tools/contracts/home";
import { type HomeSettings } from "@t3tools/contracts/homeSettings";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  type OrchestratorMcpThreadListItem,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import * as DateTime from "effect/DateTime";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as DirectAgentActivity from "../relay/DirectAgentActivity.ts";
import * as ServerSettings from "../serverSettings.ts";

import { readAsk, readLatestReply } from "./agentStatus.ts";
import * as HomeService from "./HomeService.ts";
import {
  askFloor,
  diffWatchedThreads,
  layer as HomeWatcherLayer,
  makeLinkedWatcher,
  orchestratorAsks,
  orchestratorFailure,
  reportedThreadIds,
  viewOfShell,
  type WatchedThreadState,
  withAsks,
  withLatestReplies,
} from "./HomeWatcher.ts";

const hub = EnvironmentId.make("hub");

const shell = (
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell =>
  ({
    id: ThreadId.make(id),
    title: `Thread ${id}`,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: null },
    status: "running",
    latestRunId: "run-1",
    latestRunCompletedAt: null,
    pendingRuntimeRequest: null,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    createdAt: DateTime.makeUnsafe(0),
    ...overrides,
  }) as unknown as OrchestrationV2ThreadShell;

const watching = (...ids: Array<string>): HomeSettings => ({
  threadId: ThreadId.make("home:current"),
  parkedThreadId: null,
  watchAll: false,
  watches: ids.map((id) => ({ environmentId: hub, threadId: ThreadId.make(id) })),
  orchestratorThreadId: null,
});

const done = (id: string, atMs: number, overrides: Partial<OrchestrationV2ThreadShell> = {}) =>
  shell(id, {
    status: "completed",
    latestRunId: `run-${atMs}`,
    latestRunCompletedAt: DateTime.makeUnsafe(atMs),
    ...overrides,
  } as Partial<OrchestrationV2ThreadShell>);

const settled = { settledOverride: "settled" } as const;

const run = (
  previous: ReadonlyMap<ThreadId, WatchedThreadState>,
  changed: Array<OrchestrationV2ThreadShell | [string, null]>,
  home: HomeSettings,
  knownWatchKeys: ReadonlySet<string> = new Set(home.watches.map((watch) => watch.threadId)),
) =>
  diffWatchedThreads({
    environmentId: hub,
    environmentLabel: "laptop13",
    previous,
    changed: changed.map((entry) =>
      Array.isArray(entry)
        ? { threadId: ThreadId.make(entry[0]), view: null }
        : { threadId: entry.id, view: viewOfShell(entry) },
    ),
    watching: home,
    knownWatchKeys: knownWatchKeys as ReadonlySet<ThreadId>,
    startedAtMs: 1_000,
  });

const asking = (id: string, kind: "user_input" | "command") =>
  shell(id, {
    pendingRuntimeRequest: { id: `request-${kind}`, kind, createdAt: DateTime.makeUnsafe(0) },
  } as Partial<OrchestrationV2ThreadShell>);

describe("diffWatchedThreads", () => {
  it.effect("sets a baseline first, then reports a question and a completion", () =>
    Effect.gen(function* () {
      const home = watching("a");
      // The latest run's messages, as the projection's record read returns them.
      const threads = {
        getThreadRecords: (
          _threadId: ThreadId,
          _fields: unknown,
          filter?: { messageRunIds?: ReadonlyArray<string> },
        ) =>
          Effect.succeed({
            messages: filter?.messageRunIds?.includes("run-1")
              ? [{ role: "assistant", text: `Done.\n\nAll   tests pass. ${"x".repeat(400)}` }]
              : [],
          }),
      } as unknown as Parameters<typeof readLatestReply>[0];
      const first = run(new Map(), [shell("a")], home);
      expect(first.events).toEqual([]);

      const askedShell = asking("a", "user_input");
      const asked = run(first.next, [askedShell], home);
      expect(asked.events).toMatchObject([
        { threadId: "a", kind: "question", environmentLabel: "laptop13" },
      ]);
      const askedReport = yield* withLatestReplies(asked.events, () =>
        readLatestReply(threads, askedShell),
      );
      expect(askedReport[0]?.detail).toBeUndefined();

      const doneShell = shell("a", {
        status: "completed",
        latestRunCompletedAt: DateTime.makeUnsafe(1_000),
      });
      const waiting = { ...doneShell, pendingRuntimeRequest: askedShell.pendingRuntimeRequest };
      expect(run(asked.next, [waiting], home).events).toEqual([]);
      const done = run(asked.next, [doneShell], home);
      expect(done.events).toMatchObject([{ threadId: "a", kind: "completed" }]);
      const [reported] = yield* withLatestReplies(done.events, () =>
        readLatestReply(threads, doneShell),
      );
      const detail = reported?.detail ?? "";
      expect(detail.startsWith("Done. All tests pass. xxx")).toBe(true);
      expect([detail.length, detail.endsWith("…")]).toEqual([300, true]);
      expect(
        run(
          done.next,
          [shell("a", { status: "completed", latestRunCompletedAt: DateTime.makeUnsafe(1_000) })],
          home,
        ).events,
      ).toEqual([]);
    }),
  );

  it("ignores unwatched threads and every Home thread, even when watching all", () => {
    const changed = [shell("a"), shell("home:old")];
    expect(run(new Map(), changed, watching()).next.size).toBe(0);

    const all = { ...watching(), watchAll: true };
    const baseline = run(new Map(), changed, all);
    const asked = run(baseline.next, [asking("a", "command"), asking("home:old", "command")], all);
    expect(asked.events).toMatchObject([{ threadId: "a", kind: "approval" }]);
  });

  it("reports a turn that ends on background work only once the thread is done", () => {
    const home = watching("a");
    const first = run(new Map(), [shell("a")], home);
    const subagent = {
      id: "task-1",
      kind: "subagent",
      providerInstanceId: "claudeAgent",
    } as unknown as NonNullable<OrchestrationV2ThreadShell["pendingBackgroundTasks"]>[number];
    const waiting = run(
      first.next,
      [done("a", 1_000, { pendingBackgroundTasks: [subagent] })],
      home,
    );
    expect(waiting.events).toEqual([]);
    const resumed = run(waiting.next, [done("a", 1_000, { activityRunStatus: "running" })], home);
    expect(resumed.events).toEqual([]);
    const finished = run(resumed.next, [done("a", 2_000, { pendingBackgroundTasks: [] })], home);
    expect(finished.events).toMatchObject([{ threadId: "a", kind: "completed" }]);
    expect(run(finished.next, [done("a", 2_000)], home).events).toEqual([]);
  });

  it("keeps a launched thread watched after it settles", () => {
    const home = watching();
    const first = run(new Map(), [done("home-launched:a", 1_000)], home);
    const quiet = run(first.next, [done("home-launched:a", 1_000, settled)], home);
    expect(quiet.events).toEqual([]);
    const reopened = run(quiet.next, [shell("home-launched:a")], home);
    const finished = run(reopened.next, [done("home-launched:a", 2_000)], home);
    expect(finished.events).toMatchObject([{ threadId: "home-launched:a", kind: "completed" }]);
    expect(run(finished.next, [done("home-launched:a", 2_000)], home).events).toEqual([]);
  });

  it("stays quiet for a settled thread with no new activity", () => {
    const home = watching("a");
    const first = run(new Map(), [done("a", 1_000)], home);
    const quiet = run(first.next, [done("a", 1_000, settled)], home);
    expect(quiet.events).toEqual([]);
    expect(run(quiet.next, [done("a", 1_000, settled)], home).events).toEqual([]);
  });

  it("keeps an explicit watch after its thread settles, and ends it on archive", () => {
    const home = watching("a");
    const first = run(new Map(), [done("a", 1_000)], home);
    const quiet = run(first.next, [done("a", 1_000, settled)], home);
    expect(quiet.events).toEqual([]);
    const failed = run(quiet.next, [shell("a", { status: "failed" })], home);
    expect(failed.events).toMatchObject([{ threadId: "a", kind: "failed" }]);
    const archived = run(
      failed.next,
      [shell("a", { archivedAt: DateTime.makeUnsafe(3_000) })],
      home,
    );
    expect(archived.events).toMatchObject([{ threadId: "a", kind: "ended" }]);
  });

  it("reports a question or failure at once, even with background work pending", () => {
    const home = watching();
    const pending = {
      pendingBackgroundTasks: [{ id: "task-1", kind: "background_task" }],
    } as unknown as Partial<OrchestrationV2ThreadShell>;
    const first = run(new Map(), [done("home-launched:a", 1_000, settled)], home);
    const asked = run(
      first.next,
      [{ ...asking("home-launched:a", "user_input"), ...pending }],
      home,
    );
    expect(asked.events).toMatchObject([{ threadId: "home-launched:a", kind: "question" }]);
    const failed = run(
      asked.next,
      [shell("home-launched:a", { status: "failed", ...pending })],
      home,
    );
    expect(failed.events).toMatchObject([{ threadId: "home-launched:a", kind: "failed" }]);
  });

  it("reports the first state of a thread Home launched after it started", () => {
    const created = { createdAt: DateTime.makeUnsafe(2_000) } as const;
    const launched = { ...asking("home-launched:a", "command"), ...created };
    expect(run(new Map(), [launched], watching()).events).toMatchObject([
      { threadId: "home-launched:a", kind: "approval" },
    ]);
    expect(run(new Map(), [asking("home-launched:a", "command")], watching()).events).toEqual([]);
  });

  it("ends a start-up watch on a thread archived or deleted while the server was down", () => {
    const home = watching("a", "b");
    const first = run(new Map(), [shell("a", { archivedAt: DateTime.makeUnsafe(500) })], home);
    expect(first.events).toMatchObject([{ threadId: "a", kind: "ended" }]);
    expect(run(new Map(), [["b", null]], home).events).toMatchObject([
      { threadId: "b", kind: "ended" },
    ]);
  });

  it("keeps a watch saved after start-up on a thread this server has not seen", () => {
    expect(run(new Map(), [["b", null]], watching("b"), new Set()).events).toEqual([]);
  });

  it("reports the first state of a thread created after start-up, even when watching all", () => {
    const all = { ...watching(), watchAll: true };
    const created = asking("a", "user_input");
    const fresh = {
      ...created,
      createdAt: DateTime.makeUnsafe(2_000),
    } as OrchestrationV2ThreadShell;
    const old = { ...created, createdAt: DateTime.makeUnsafe(500) } as OrchestrationV2ThreadShell;
    expect(run(new Map(), [fresh], all).events).toMatchObject([
      { threadId: "a", kind: "question" },
    ]);
    expect(run(new Map(), [old], all).events).toEqual([]);
  });

  it("reports a failed run once per run", () => {
    const home = watching("a");
    const first = run(new Map(), [shell("a")], home);
    const failed = run(first.next, [shell("a", { status: "failed" })], home);
    expect(failed.events).toMatchObject([{ threadId: "a", kind: "failed" }]);
    expect(run(failed.next, [shell("a", { status: "failed" })], home).events).toEqual([]);
  });
});

describe("makeLinkedWatcher", () => {
  const laptop = EnvironmentId.make("laptop");

  const item = (
    id: string,
    overrides: Partial<OrchestratorMcpThreadListItem> = {},
  ): OrchestratorMcpThreadListItem =>
    ({
      threadId: ThreadId.make(id),
      title: `Thread ${id}`,
      status: "running",
      latestRunId: RunId.make("run-1"),
      relationshipToParent: null,
      createdAt: DateTime.formatIso(DateTime.makeUnsafe(2_000)),
      ...overrides,
    }) as OrchestratorMcpThreadListItem;

  const waitingOn = (kind: "question" | "approval") => ({
    pendingRequest: { requestId: RuntimeRequestId.make(`request-${kind}`), kind },
  });

  const setup = () => {
    const remote = {
      listed: [] as Array<OrchestratorMcpThreadListItem> | null,
      listCalls: 0,
      projects: [] as Array<{ id: string; title: string }>,
      projectCalls: 0,
      homeOn: true,
      orchestratorOn: false,
      cardOn: false,
      questionOpen: true,
      questionIds: [] as Array<RuntimeRequestId>,
      questionListFails: false,
      pending: undefined as
        | Array<{ requestId: RuntimeRequestId; kind: "question" | "approval" | "card" }>
        | undefined,
    };
    const floors: Array<Effect.Effect<void>> = [];
    const notices: Array<HomeService.MainNotice> = [];
    const reports: Array<ReadonlyArray<HomeWatchEvent>> = [];
    const card: Array<{ threadId: ThreadId; state: RelayAgentActivityState | null }> = [];
    const links = { names: [{ environmentId: laptop, label: "Laptop" }] };
    const peers = {
      call: (input: Parameters<PeerMcpClient.PeerMcpClient["Service"]["call"]>[0]) => {
        if (input.tool === "t3_thread_read") {
          return Effect.succeed({
            items: [
              {
                itemId: "card-1",
                type: "secret_request",
                text: "Asked the user for GitHub token: pending.",
              },
              { type: "assistant_message", runId: "run-1", text: "All  tests pass." },
            ],
          });
        }
        if (input.tool === "t3_pending_request" && input.arguments.action === "list") {
          return remote.questionListFails
            ? Effect.fail(
                new OrchestratorMcpFailure({ code: "orchestration_error", message: "Link down." }),
              )
            : Effect.succeed({
                requestIds: remote.questionIds,
                ...(remote.pending === undefined ? {} : { pending: remote.pending }),
              });
        }
        if (input.tool === "t3_pending_request") {
          return remote.questionOpen && input.arguments.requestId !== "card-1"
            ? Effect.succeed({
                requestId: RuntimeRequestId.make("request-question"),
                questions: [{ id: "q", header: "Pick", question: "Ship it?", options: [] }],
              })
            : Effect.fail(
                new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "The user-input request was already answered.",
                }),
              );
        }
        if (input.tool === "t3_project_list") {
          remote.projectCalls += 1;
          return Effect.succeed({ projects: remote.projects, nextCursor: null });
        }
        remote.listCalls += 1;
        return remote.listed === null
          ? Effect.fail(
              new OrchestratorMcpFailure({ code: "orchestration_error", message: "Link down." }),
            )
          : Effect.succeed({ threads: remote.listed });
      },
    } as unknown as PeerMcpClient.PeerMcpClient["Service"];
    const watcher = makeLinkedWatcher({
      peers,
      links: {
        names: Effect.sync(() => links.names),
      },
      home: {
        report: ({ events }) =>
          Effect.sync(() => (reports.push(events), remote.orchestratorOn ? events : [])),
        notifyMain: (notice) => Effect.sync(() => (notices.push(notice), true)),
      },
      homeOn: Effect.sync(() => remote.homeOn),
      orchestratorOn: Effect.sync(() => remote.orchestratorOn),
      orchestratorStopped: Effect.suspend(() =>
        remote.orchestratorOn ? Effect.never : Effect.void,
      ),
      activity: {
        publish: (change) => Effect.sync(() => void card.push(change)),
        isEnabled: Effect.sync(() => remote.cardOn),
      },
      localEnvironmentId: hub,
      startedAtMs: 1_000,
      fork: (floor) => Effect.sync(() => void floors.push(Effect.ignore(floor))),
    });
    const runFloors = Effect.gen(function* () {
      const running = yield* Effect.forEach(floors.splice(0), (floor) => Effect.forkChild(floor));
      yield* TestClock.adjust("3 minutes");
      yield* Effect.forEach(running, Fiber.join);
    });
    return { remote, reports, card, links, watcher, notices, runFloors };
  };

  it.effect("wakes Home once per change of a thread it launched there, then stops polling", () =>
    Effect.gen(function* () {
      const { remote, reports, watcher } = setup();
      remote.listed = [item("home-launched:a")];
      yield* watcher.poll;
      remote.listed = [item("home-launched:a", waitingOn("approval"))];
      yield* watcher.poll;
      remote.listed = [item("home-launched:a", { status: "completed" })];
      yield* watcher.poll;
      expect(reports).toEqual([
        [
          {
            environmentId: laptop,
            environmentLabel: "Laptop",
            threadId: "home-launched:a",
            title: "Thread home-launched:a",
            kind: "approval",
            requestId: "request-approval",
            ask: "Ship it?",
          },
        ],
        [expect.objectContaining({ kind: "completed", detail: "All tests pass." })],
      ]);

      yield* watcher.poll;
      expect(remote.listCalls).toBe(3);
      yield* watcher.homeMayHaveLaunched;
      yield* watcher.poll;
      expect([remote.listCalls, reports.length]).toEqual([4, 2]);
    }),
  );

  it.effect("keeps polling a finished thread there while a request still waits on it", () =>
    Effect.gen(function* () {
      const { remote, watcher } = setup();
      remote.listed = [item("home-launched:a", { status: "completed", ...waitingOn("approval") })];
      yield* watcher.poll;
      yield* watcher.poll;
      expect(remote.listCalls).toBe(2);
      remote.listed = [item("home-launched:a", { status: "completed" })];
      yield* watcher.poll;
      yield* watcher.poll;
      expect(remote.listCalls).toBe(3);
    }),
  );

  it.effect("wakes nothing while the link is down and keeps polling until it answers", () =>
    Effect.gen(function* () {
      const { remote, reports, watcher } = setup();
      remote.listed = [item("home-launched:a")];
      yield* watcher.poll;
      remote.listed = null;
      yield* watcher.poll;
      yield* watcher.poll;
      expect([remote.listCalls, reports.length]).toEqual([3, 0]);
      remote.listed = [item("home-launched:a", { status: "failed" })];
      yield* watcher.poll;
      expect(reports).toEqual([[expect.objectContaining({ kind: "failed" })]]);
    }),
  );

  it.effect(
    "repeats nothing after a restart or Home coming back, but floors the asks still waiting",
    () =>
      Effect.gen(function* () {
        const { remote, reports, watcher, notices, runFloors } = setup();
        remote.orchestratorOn = true;
        const before = { createdAt: DateTime.formatIso(DateTime.makeUnsafe(500)) };
        remote.listed = [
          item("home-launched:a", { ...before, status: "completed" }),
          item("home-launched:b", { ...before, ...waitingOn("question") }),
        ];
        yield* watcher.poll;
        yield* watcher.poll;
        yield* runFloors;
        const floored = expect.objectContaining({
          kind: "ask",
          threadId: "home-launched:b",
          requestId: "request-question",
          text: "Ship it?",
        });
        expect(notices).toEqual([floored]);

        yield* watcher.homeMayHaveLaunched;
        yield* watcher.poll;
        yield* runFloors;
        expect(reports).toEqual([]);
        expect(notices).toEqual([floored, floored]);
      }),
  );

  it.effect("asks the linked machine again before the floor hands Main an ask", () =>
    Effect.gen(function* () {
      const { remote, watcher, notices, runFloors } = setup();
      remote.orchestratorOn = true;
      remote.listed = [item("home-launched:a"), item("home-launched:b")];
      yield* watcher.poll;
      remote.listed = [
        item("home-launched:a", waitingOn("question")),
        item("home-launched:b", waitingOn("approval")),
      ];
      yield* watcher.poll;
      // Both were answered after that poll; the approval's thread was settled too.
      remote.questionOpen = false;
      remote.listed = [];
      yield* runFloors;
      expect(notices).toEqual([]);

      const pendingOn = (requestId: string, kind: "question" | "approval") =>
        item("home-launched:b", {
          pendingRequest: { requestId: RuntimeRequestId.make(requestId), kind },
        });
      remote.listed = [pendingOn("deploy", "approval")];
      yield* watcher.poll;
      // The listing shows an approval before any question, so a question there means it is gone.
      remote.listed = [pendingOn("later", "question")];
      yield* runFloors;
      expect(notices).toEqual([]);

      remote.listed = [pendingOn("release", "approval")];
      yield* watcher.poll;
      // A newer approval hides whether this one is still pending, so Main is told.
      remote.listed = [pendingOn("newer", "approval")];
      yield* runFloors;
      expect(notices).toEqual([
        expect.objectContaining({ threadId: "home-launched:b", requestId: "release" }),
      ]);

      remote.listed = [pendingOn("final", "approval")];
      yield* watcher.poll;
      remote.orchestratorOn = false;
      yield* runFloors;
      expect(notices.map((notice) => notice.requestId)).toEqual(["release", "final"]);
    }),
  );

  it.effect("floors every question a thread there waits on, not only the request it shows", () =>
    Effect.gen(function* () {
      const { remote, watcher, notices, runFloors } = setup();
      remote.orchestratorOn = true;
      remote.listed = [item("home-launched:a")];
      yield* watcher.poll;
      // A question and an approval arrive before the next poll; the listing shows the approval.
      remote.questionIds = [RuntimeRequestId.make("request-question")];
      remote.listed = [item("home-launched:a", waitingOn("approval"))];
      yield* watcher.poll;
      yield* watcher.poll;
      yield* runFloors;
      expect(notices.map((notice) => notice.requestId).toSorted()).toEqual([
        "request-approval",
        "request-question",
      ]);

      // Another question arrives while the approval stays shown, so the listing does not change;
      // listing its questions fails once and is tried again.
      remote.questionIds = [
        RuntimeRequestId.make("request-question"),
        RuntimeRequestId.make("later"),
      ];
      remote.questionListFails = true;
      yield* watcher.poll;
      remote.questionListFails = false;
      yield* watcher.poll;
      yield* runFloors;
      expect(notices.slice(2).map((notice) => notice.requestId)).toContain("later");
    }),
  );

  it.effect("floors every approval and card a thread there waits on, behind the one it shows", () =>
    Effect.gen(function* () {
      const { remote, watcher, notices, runFloors } = setup();
      remote.orchestratorOn = true;
      remote.listed = [item("home-launched:a")];
      yield* watcher.poll;
      const waits = (requestId: string, kind: "question" | "approval" | "card") => ({
        requestId: RuntimeRequestId.make(requestId),
        kind,
      });
      // Two approvals and a secret card arrive between polls; the listing shows only the last.
      remote.pending = [
        waits("first", "approval"),
        waits("card-1", "card"),
        waits("shown", "approval"),
      ];
      remote.listed = [
        item("home-launched:a", {
          pendingRequest: { requestId: RuntimeRequestId.make("shown"), kind: "approval" },
        }),
      ];
      yield* watcher.poll;
      yield* runFloors;
      expect(notices.map((notice) => [notice.requestId, notice.text]).toSorted()).toEqual([
        ["card-1", "Asked the user for GitHub token: pending."],
        ["first", "Ship it?"],
        ["shown", "Ship it?"],
      ]);
    }),
  );

  it.effect("tells Main only of the very request still waiting there, while the link lasts", () =>
    Effect.gen(function* () {
      const { remote, watcher, links, notices, runFloors } = setup();
      remote.orchestratorOn = true;
      remote.listed = [item("home-launched:a")];
      yield* watcher.poll;
      const approval = (requestId: string) => ({
        requestId: RuntimeRequestId.make(requestId),
        kind: "approval" as const,
      });
      remote.pending = [approval("first"), approval("second")];
      remote.listed = [item("home-launched:a", { pendingRequest: approval("second") })];
      yield* watcher.poll;
      // The first was answered; the second still shows.
      remote.pending = [approval("second")];
      yield* runFloors;
      expect(notices.map((notice) => notice.requestId)).toEqual(["second"]);

      remote.pending = [approval("answered")];
      remote.listed = [item("home-launched:a", { pendingRequest: approval("answered") })];
      yield* watcher.poll;
      // It was answered and a newer approval shows, but listing what waits there fails: unknown, so not sent.
      remote.pending = [approval("newer")];
      remote.listed = [item("home-launched:a", { pendingRequest: approval("newer") })];
      remote.questionListFails = true;
      yield* runFloors;
      expect(notices).toHaveLength(1);
      remote.questionListFails = false;
      yield* watcher.poll;
      yield* runFloors;
      expect(notices.map((notice) => notice.requestId)).toEqual(["second", "newer"]);

      remote.pending = [approval("third")];
      remote.listed = [item("home-launched:a", { pendingRequest: approval("third") })];
      yield* watcher.poll;
      links.names = [];
      yield* runFloors;
      expect(notices).toHaveLength(2);
    }),
  );

  it.effect("ignores threads Home did not launch, and stops polling for them", () =>
    Effect.gen(function* () {
      const { remote, reports, watcher } = setup();
      remote.listed = [item("plain", waitingOn("question"))];
      yield* watcher.poll;
      yield* watcher.poll;
      expect([remote.listCalls, reports.length]).toEqual([1, 0]);
    }),
  );

  it.effect("puts Home's threads on a linked machine on the phone's card", () =>
    Effect.gen(function* () {
      const { remote, card, watcher } = setup();
      const updatedAt = (ms: number) => ({
        updatedAt: DateTime.formatIso(DateTime.makeUnsafe(ms)),
      });
      remote.listed = [item("home-launched:a", { model: "claude-opus-5-5", ...updatedAt(3_000) })];
      yield* watcher.poll;
      remote.listed = [item("home-launched:a", { model: "claude-opus-5-5", ...updatedAt(4_000) })];
      yield* watcher.poll;
      remote.listed = [
        item("home-launched:a", {
          model: "claude-opus-5-5",
          ...waitingOn("approval"),
          ...updatedAt(5_000),
        }),
      ];
      yield* watcher.poll;
      remote.listed = [];
      yield* watcher.poll;
      expect(card).toEqual([
        {
          threadId: "home-launched:a",
          state: expect.objectContaining({
            environmentId: laptop,
            threadId: "home-launched:a",
            threadTitle: "Thread home-launched:a",
            projectTitle: "Laptop",
            modelTitle: "claude-opus-5-5",
            phase: "running",
            deepLink: "/threads/laptop/home-launched%3Aa",
          }),
        },
        {
          threadId: "home-launched:a",
          state: expect.objectContaining({ phase: "waiting_for_approval" }),
        },
        { threadId: "home-launched:a", state: null },
      ]);
    }),
  );

  it.effect("puts the user's own threads on a linked machine on the phone's card", () =>
    Effect.gen(function* () {
      const { remote, card, watcher } = setup();
      remote.cardOn = true;
      remote.projects = [{ id: "project-site", title: "Website" }];
      yield* watcher.poll;
      remote.listed = [item("plain", { projectId: ProjectId.make("project-site") })];
      yield* watcher.poll;
      expect(card).toEqual([
        {
          threadId: "plain",
          state: expect.objectContaining({
            environmentId: laptop,
            projectTitle: "Website",
            phase: "running",
            deepLink: "/threads/laptop/plain",
          }),
        },
      ]);
    }),
  );

  it.effect("shows a thread once, leaving Home's and delegated work to this server's rows", () =>
    Effect.gen(function* () {
      const { remote, card, watcher } = setup();
      remote.cardOn = true;
      const delegatedFrom = (environmentId: EnvironmentId) => ({
        delegatedFrom: { environmentId, threadId: ThreadId.make("parent"), title: "Parent" },
      });
      remote.listed = [
        item("home:there"),
        item("home-orchestrator:there"),
        item("delegated", delegatedFrom(hub)),
        item("delegated-asks", { ...delegatedFrom(hub), ...waitingOn("question") }),
        item("from-elsewhere", delegatedFrom(EnvironmentId.make("other"))),
      ];
      yield* watcher.poll;
      expect(card.map(({ threadId, state }) => [threadId, state?.phase])).toEqual([
        ["delegated-asks", "waiting_for_input"],
        ["from-elsewhere", "running"],
      ]);
    }),
  );

  it.effect("lists each link once per poll and its projects only when a new one appears", () =>
    Effect.gen(function* () {
      const { remote, reports, card, watcher } = setup();
      remote.cardOn = true;
      remote.homeOn = false;
      const inProject = (id: string, projectId: string) =>
        item(id, { projectId: ProjectId.make(projectId) });
      remote.projects = [{ id: "site", title: "Website" }];
      remote.listed = [inProject("a", "site")];
      yield* watcher.poll;
      yield* watcher.poll;
      expect([remote.listCalls, remote.projectCalls, card.length]).toEqual([2, 1, 1]);
      remote.projects.push({ id: "app", title: "App" });
      remote.listed = [inProject("a", "site"), inProject("b", "app"), item("home-launched:c")];
      yield* watcher.poll;
      yield* watcher.poll;
      expect([remote.listCalls, remote.projectCalls, reports.length]).toEqual([4, 2, 0]);
      expect(card.slice(1).map(({ state }) => state?.projectTitle)).toEqual(["App", "Laptop"]);
    }),
  );

  it.effect("leaves threads that finished before this server started off the card", () =>
    Effect.gen(function* () {
      const { remote, card, watcher } = setup();
      remote.cardOn = true;
      const finishedAt = (ms: number) => ({
        status: "completed" as const,
        updatedAt: DateTime.formatIso(DateTime.makeUnsafe(ms)),
      });
      remote.listed = [item("before", finishedAt(500)), item("since", finishedAt(3_000))];
      yield* watcher.poll;
      expect(card.map(({ threadId }) => threadId)).toEqual(["since"]);
    }),
  );

  it.effect("takes a linked machine's threads off the card when its link goes", () =>
    Effect.gen(function* () {
      const { remote, card, links, watcher } = setup();
      remote.listed = [item("home-launched:a")];
      yield* watcher.poll;
      links.names = [];
      yield* watcher.poll;
      expect(card.map(({ state }) => state?.phase ?? null)).toEqual(["running", null]);
    }),
  );

  it.effect("hands Main a secret card there, which has no request to read by id", () =>
    Effect.gen(function* () {
      const { remote, reports, watcher, notices, runFloors } = setup();
      remote.orchestratorOn = true;
      remote.listed = [item("home-launched:a")];
      yield* watcher.poll;
      const card = item("home-launched:a", {
        pendingRequest: { requestId: RuntimeRequestId.make("card-1"), kind: "question" },
      });
      remote.listed = [card];
      yield* watcher.poll;
      const ask = "Asked the user for GitHub token: pending.";
      expect(reports).toEqual([
        [expect.objectContaining({ kind: "question", requestId: "card-1", ask })],
      ]);
      yield* runFloors;
      expect(notices).toEqual([
        expect.objectContaining({ kind: "ask", requestId: "card-1", text: ask }),
      ]);

      remote.listed = [item("home-launched:a")];
      yield* watcher.poll;
      remote.listed = [card];
      yield* watcher.poll;
      remote.listed = [item("home-launched:a")];
      yield* runFloors;
      expect(notices).toHaveLength(1);
    }),
  );
});

describe("asks", () => {
  it.effect("a question report quotes the request it is about, options included", () =>
    Effect.gen(function* () {
      const threads = {
        getThreadRecords: () =>
          Effect.succeed({
            turnItems: [
              {
                type: "user_input_request",
                requestId: "request-user_input",
                questions: [
                  {
                    id: "q",
                    header: "Deploy",
                    question: "Which region first?",
                    options: [
                      { label: "eu-west", description: "Most users" },
                      { label: "us-east", description: "" },
                    ],
                  },
                ],
              },
            ],
          }),
      } as unknown as Parameters<typeof readAsk>[0];
      const { events } = run(
        run(new Map(), [shell("a")], watching("a")).next,
        [asking("a", "user_input")],
        watching("a"),
      );
      const [reported] = yield* withAsks(events, (threadId, requestId) =>
        readAsk(threads, threadId, requestId),
      );
      expect(reported).toMatchObject({
        kind: "question",
        requestId: "request-user_input",
        ask: "Which region first?\n- eu-west: Most users\n- us-east",
      });
    }),
  );

  it.effect("the floor hands Main a request still pending after the delay, once", () =>
    Effect.gen(function* () {
      const notices: Array<HomeService.MainNotice> = [];
      const notifyMain = (notice: HomeService.MainNotice) =>
        Effect.sync(() => (notices.push(notice), true));
      const pending = { value: true };
      const approval: HomeWatchEvent = {
        environmentId: hub,
        threadId: ThreadId.make("home-launched:a"),
        title: "Deploy",
        kind: "approval",
        requestId: RuntimeRequestId.make("r1"),
        ask: "Run deploy.sh",
      };
      const stillPending = () => Effect.sync(() => pending.value);

      const waiting = yield* askFloor(approval, stillPending, notifyMain).pipe(Effect.forkChild);
      yield* TestClock.adjust("2 minutes");
      expect(notices).toEqual([]);
      yield* TestClock.adjust("1 minute");
      yield* Fiber.join(waiting);
      expect(notices).toEqual([
        {
          kind: "ask",
          environmentId: hub,
          threadId: "home-launched:a",
          title: "Deploy",
          requestId: "r1",
          text: "Run deploy.sh",
        },
      ]);

      pending.value = false;
      const answered = yield* askFloor(approval, stillPending, notifyMain).pipe(Effect.forkChild);
      yield* TestClock.adjust("3 minutes");
      yield* Fiber.join(answered);
      expect(notices).toHaveLength(1);
    }),
  );
});

describe("layer", () => {
  const ask = (id: string, kind: string) => ({ id, kind, status: "pending" });

  const setup = Effect.gen(function* () {
    const home: { value: HomeSettings } = {
      value: { ...watching(), orchestratorThreadId: ThreadId.make("home-orchestrator:o") },
    };
    const requests = new Map<string, Array<ReturnType<typeof ask>>>();
    const notices: Array<HomeService.MainNotice> = [];
    const reporting = { fails: false };
    const mirrors = { count: 0 };
    const domainEvents = yield* Queue.unbounded<{ readonly threadId: ThreadId }>();
    const settingsChanges = yield* PubSub.unbounded<unknown>();
    const shellOf = (id: ThreadId) => {
      const [first] = requests.get(id) ?? [];
      return requests.has(id)
        ? shell(id, {
            createdAt: DateTime.makeUnsafe(1),
            pendingRuntimeRequest:
              first === undefined
                ? null
                : { id: first.id, kind: first.kind === "user_input" ? "user_input" : "command" },
          } as Partial<OrchestrationV2ThreadShell>)
        : null;
    };
    const layer = HomeWatcherLayer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Orchestrator.OrchestratorV2, {
            streamDomainEvents: Stream.fromQueue(domainEvents),
          } as unknown as Orchestrator.OrchestratorV2["Service"]),
          Layer.succeed(ThreadManagementService.ThreadManagementService, {
            getThreadShell: (id: ThreadId) => Effect.succeed(shellOf(id)),
            listProjectThreads: () => Effect.succeed([...requests.keys()].map((id) => ({ id }))),
            getShellSnapshot: (options: { readonly threadIds: ReadonlyArray<ThreadId> }) =>
              Effect.succeed({
                threads: options.threadIds.flatMap((id) => {
                  const found = shellOf(id);
                  return found === null ? [] : [found];
                }),
              }),
            getThreadRecords: (id: ThreadId) =>
              Effect.succeed({ runtimeRequests: requests.get(id) ?? [], turnItems: [] }),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          Layer.succeed(ServerSettings.ServerSettingsService, {
            getSettings: Effect.sync(() => ({ home: home.value })),
            subscribeChanges: PubSub.subscribe(settingsChanges).pipe(
              Effect.map(Stream.fromSubscription),
            ),
          } as unknown as ServerSettings.ServerSettingsService["Service"]),
          Layer.succeed(HomeService.HomeService, {
            archiveFormerHomes: Effect.void,
            dropGoneOrchestrator: Effect.void,
            reconcileResults: Effect.void,
            recoverAfterRestart: Effect.void,
            mirrorCustomMode: Effect.sync(() => void mirrors.count++),
            report: ({ events }) =>
              reporting.fails
                ? Effect.fail(new HomeUnavailableError({ message: "Home could not be woken." }))
                : Effect.succeed(events),
            notifyMain: (notice) =>
              home.value.threadId === null
                ? Effect.fail(new HomeUnavailableError({ message: "Main is off." }))
                : Effect.sync(() => (notices.push(notice), true)),
          } as Partial<HomeService.HomeService["Service"]> as HomeService.HomeService["Service"]),
          Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(hub),
            getDescriptor: Effect.succeed({ label: "Laptop" }),
          } as unknown as ServerEnvironment.ServerEnvironment["Service"]),
          Layer.succeed(PeerMcpClient.PeerMcpClient, {} as PeerMcpClient.PeerMcpClient["Service"]),
          Layer.succeed(PeerLinks.PeerLinks, {
            names: Effect.succeed([]),
          } as unknown as PeerLinks.PeerLinks["Service"]),
          Layer.succeed(DirectAgentActivity.DirectAgentActivity, {
            isEnabled: Effect.succeed(false),
          } as unknown as DirectAgentActivity.DirectAgentActivity["Service"]),
        ),
      ),
    );
    const change = (threadId: string) =>
      Queue.offer(domainEvents, { threadId: ThreadId.make(threadId) });
    const setHome = (threadId: string | null) =>
      Effect.suspend(() => {
        home.value = {
          ...home.value,
          threadId: threadId === null ? null : ThreadId.make(threadId),
        };
        return PubSub.publish(settingsChanges, { home: home.value });
      });
    const setWatches = (...threadIds: Array<string>) =>
      Effect.suspend(() => {
        home.value = {
          ...home.value,
          watches: threadIds.map((id) => ({ environmentId: hub, threadId: ThreadId.make(id) })),
        };
        return PubSub.publish(settingsChanges, { home: home.value });
      });
    const setOrchestrator = (threadId: string | null) =>
      Effect.suspend(() => {
        home.value = {
          ...home.value,
          orchestratorThreadId: threadId === null ? null : ThreadId.make(threadId),
        };
        return PubSub.publish(settingsChanges, { home: home.value });
      });
    return {
      layer,
      requests,
      notices,
      reporting,
      mirrors,
      change,
      setHome,
      setWatches,
      setOrchestrator,
    };
  });

  it.effect(
    "floors every ask a thread waits on, though its report fails, and again when Home is back",
    () =>
      Effect.gen(function* () {
        const { layer, requests, notices, reporting, change, setHome, setOrchestrator } =
          yield* setup;
        yield* Layer.build(layer);
        yield* TestClock.adjust("2 seconds");
        // The shell names only the approval, but the question waits too.
        requests.set("home-launched:a", [ask("deploy", "command"), ask("pick", "user_input")]);
        reporting.fails = true;
        yield* change("home-launched:a");
        yield* TestClock.adjust("2 seconds");
        reporting.fails = false;
        yield* TestClock.adjust("3 minutes");
        expect(notices.map((notice) => notice.requestId).toSorted()).toEqual(["deploy", "pick"]);

        requests.set("home-launched:a", [ask("later", "user_input")]);
        yield* change("home-launched:a");
        yield* TestClock.adjust("2 seconds");
        // Its floor fires while Home is off, so it tells no one.
        yield* setHome(null);
        yield* TestClock.adjust("3 minutes");
        yield* setHome("home:current");
        yield* TestClock.adjust("3 minutes");
        expect(notices.slice(2).map((notice) => notice.requestId)).toEqual(["later"]);

        const solo = ask("solo", "user_input");
        requests.set("home-launched:a", [solo, ask("answered", "command")]);
        yield* change("home-launched:a");
        yield* TestClock.adjust("2 seconds");
        requests.set("home-launched:a", [solo]);
        yield* setOrchestrator(null);
        yield* TestClock.adjust("1 second");
        expect(notices.slice(3)).toMatchObject([
          { threadId: "home-launched:a", requestId: "solo" },
        ]);
        yield* TestClock.adjust("3 minutes");
        expect(notices).toHaveLength(4);
      }).pipe(Effect.scoped),
  );

  it.effect("gives each new Orchestrator Home's custom mode, even one replacing another", () =>
    Effect.gen(function* () {
      const { layer, mirrors, setOrchestrator } = yield* setup;
      yield* Layer.build(layer);
      yield* TestClock.adjust("2 seconds");
      expect(mirrors.count).toBe(1);
      yield* setOrchestrator("home-orchestrator:replacement");
      yield* TestClock.adjust("1 second");
      expect(mirrors.count).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "floors a watched thread's asks when the watch starts, and drops them when it ends",
    () =>
      Effect.gen(function* () {
        const { layer, requests, notices, change, setWatches } = yield* setup;
        yield* Layer.build(layer);
        yield* TestClock.adjust("2 seconds");
        requests.set("mine", [ask("pick", "user_input")]);
        yield* setWatches("mine");
        yield* TestClock.adjust("2 seconds");
        yield* TestClock.adjust("3 minutes");
        expect(notices.map((notice) => notice.requestId)).toEqual(["pick"]);

        requests.delete("mine");
        requests.set("other", [ask("deploy", "command")]);
        yield* setWatches("mine", "other");
        yield* change("other");
        yield* TestClock.adjust("2 seconds");
        yield* setWatches("mine");
        yield* TestClock.adjust("3 minutes");
        expect(notices.map((notice) => notice.requestId)).toEqual(["pick"]);
      }).pipe(Effect.scoped),
  );
});

describe("orchestratorFailure", () => {
  it.effect("tells Main of a failed Orchestrator run with its error, else its last reply", () =>
    Effect.gen(function* () {
      const orchestrator = (overrides: Partial<OrchestrationV2ThreadShell>) =>
        shell("home-orchestrator:o", { latestRunId: RunId.make("run-9"), ...overrides });
      const reply = () => Effect.succeed("I could not reach the  linked machine.");
      const failed = (overrides: Partial<OrchestrationV2ThreadShell>) =>
        orchestratorFailure(orchestrator({ status: "failed", ...overrides }), reply);

      expect(yield* failed({ lastError: "Usage limit reached." })).toEqual({
        kind: "failure",
        threadId: "home-orchestrator:o",
        runId: "run-9",
        text: "The Orchestrator's run failed, so news of jobs may not reach you until it runs again. Its last error: Usage limit reached.",
      });
      expect((yield* failed({ lastError: null }))?.text).toContain(
        "Its last reply: I could not reach the linked machine.",
      );
      expect(yield* orchestratorFailure(orchestrator({ status: "running" }), reply)).toBeNull();
      expect(yield* failed({ archivedAt: DateTime.makeUnsafe(0) })).toBeNull();
    }),
  );

  it.effect("hands Main each question, approval or card the Orchestrator itself waits on", () =>
    Effect.gen(function* () {
      const threads = {
        getThreadRecords: () =>
          Effect.succeed({
            runtimeRequests: [
              { id: "q1", kind: "user_input", status: "pending" },
              { id: "a1", kind: "command", status: "pending" },
              { id: "old", kind: "user_input", status: "resolved" },
            ],
            turnItems: [
              {
                type: "user_input_request",
                requestId: "q1",
                questions: [{ id: "q", header: "Repo", question: "Which repo?", options: [] }],
              },
            ],
          }),
        getThreadShell: () => Effect.succeed(asking("home-orchestrator:o", "user_input")),
      } as unknown as Parameters<typeof orchestratorAsks>[1];
      const waiting = asking("home-orchestrator:o", "user_input");

      expect(yield* orchestratorAsks(waiting, threads)).toEqual([
        { kind: "ask", threadId: "home-orchestrator:o", requestId: "q1", text: "Which repo?" },
        {
          kind: "ask",
          threadId: "home-orchestrator:o",
          requestId: "a1",
          text: "Needs an approval.",
        },
      ]);
      expect(yield* orchestratorAsks(shell("home-orchestrator:o"), threads)).toEqual([]);

      const secret = shell("home-orchestrator:o", {
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("card-1"),
          kind: "user_input",
          createdAt: DateTime.makeUnsafe(0),
          blocking: true,
          userOnly: true,
        },
      });
      const cardThreads = {
        getThreadRecords: () =>
          Effect.succeed({
            runtimeRequests: [],
            turnItems: [
              {
                type: "secret_request",
                id: "card-1",
                label: "GitHub token",
                reason: "To push the release branch.",
                secretStatus: "pending",
              },
            ],
          }),
        getThreadShell: () => Effect.succeed(secret),
      } as unknown as Parameters<typeof orchestratorAsks>[1];
      expect(yield* orchestratorAsks(secret, cardThreads)).toEqual([
        {
          kind: "ask",
          threadId: "home-orchestrator:o",
          requestId: "card-1",
          text: "Asks for GitHub token.\nTo push the release branch.",
        },
      ]);
      expect(
        yield* orchestratorAsks(
          { ...waiting, archivedAt: DateTime.makeUnsafe(0) } as OrchestrationV2ThreadShell,
          threads,
        ),
      ).toEqual([]);
    }),
  );
});

describe("reportedThreadIds", () => {
  it("re-floors asks of the threads Home launched or watches here, never its own", () => {
    const ids = ["home-launched:a", "watched", "plain", "home:main", "home-orchestrator:o"].map(
      (id) => ThreadId.make(id),
    );
    const elsewhere = {
      environmentId: EnvironmentId.make("box"),
      threadId: ThreadId.make("plain"),
    };
    const home = { ...watching("watched"), watches: [...watching("watched").watches, elsewhere] };
    expect(reportedThreadIds(home, hub, ids)).toEqual(["home-launched:a", "watched"]);
    expect(reportedThreadIds({ ...home, watchAll: true }, hub, ids)).toEqual([
      "home-launched:a",
      "watched",
      "plain",
    ]);
  });
});
