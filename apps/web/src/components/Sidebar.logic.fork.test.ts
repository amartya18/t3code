import { withoutHomeThreads } from "@t3tools/client-runtime/state/home";
import { selectHomeChildren } from "@t3tools/client-runtime/state/home-children";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { resolveHomeRowStatus } from "@t3tools/client-runtime/state/home-row";
import {
  resolveSidebarDropTarget,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";
import { homeRowLines, homeRowSummary } from "./sidebar/homeRow.fork";
import { makeThreadFixture } from "../test-fixtures";

describe("sidebar Home thread", () => {
  it("hides each environment's current Home thread and the Orchestrator's, which open from Home", () => {
    const environmentId = EnvironmentId.make("environment-primary");
    const otherEnvironmentId = EnvironmentId.make("environment-remote");
    const homeThreadId = ThreadId.make("home:current");
    const otherHomeThreadId = ThreadId.make("home:remote");
    const current = makeThreadFixture({ id: homeThreadId, environmentId });
    const older = makeThreadFixture({ id: ThreadId.make("home:older"), environmentId });
    const sameIdElsewhere = makeThreadFixture({
      id: homeThreadId,
      environmentId: otherEnvironmentId,
    });
    const otherHome = makeThreadFixture({
      id: otherHomeThreadId,
      environmentId: otherEnvironmentId,
    });
    const orchestrator = makeThreadFixture({
      id: ThreadId.make("home-orchestrator:current"),
      environmentId,
    });

    expect(
      withoutHomeThreads(
        [current, older, sameIdElsewhere, otherHome, orchestrator],
        [
          { environmentId, threadId: homeThreadId },
          { environmentId: otherEnvironmentId, threadId: otherHomeThreadId },
        ],
      ).map((thread) => `${thread.environmentId}:${thread.id}`),
    ).toEqual([`${environmentId}:home:older`, `${otherEnvironmentId}:${homeThreadId}`]);
  });
});

describe("dragging", () => {
  const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
  const row = (key: string, section: SidebarSection): SidebarListItem => ({
    kind: "thread",
    key,
    section,
  });
  const items: readonly SidebarListItem[] = [
    marker("pinned-header"),
    row("p1", "pinned"),
    marker("pinned-divider"),
    row("a1", "active"),
    row("a2", "active"),
    marker("working-header"),
    row("w1", "working"),
    marker("settled-header"),
    row("s1", "settled"),
  ];

  it("keeps Pinned first below the Threads header, and drops only into Settled while it is collapsed", () => {
    const listed = [marker("threads-header"), ...items];
    expect(resolveSidebarDropTarget(listed, "a1", "p1")).toMatchObject({
      section: "pinned",
      pinnedOrder: ["a1", "p1"],
      activeOrder: ["a2"],
    });
    expect(resolveSidebarDropTarget(listed, "p1", "a2")?.section).toBe("active");
    expect(resolveSidebarDropTarget(listed, "a1", "p1", false)).toBeNull();
    expect(resolveSidebarDropTarget(listed, "p1", "a2", false)).toBeNull();
    expect(resolveSidebarDropTarget(listed, "a1", "s1", false)?.section).toBe("settled");
  });
});

describe("resolveHomeRowStatus", () => {
  it.each([
    ["Home idle, a child working", "ready", "working", "working"],
    ["Home blocked waiting on a working child", "waiting", "working", "working"],
    ["Home failed, a child still working", "failed", "working", "working"],
    ["a child's question over Home's own work", "working", "question", "input"],
    ["a child's approval", "ready", "approval", "approval"],
    ["Home's own approval over a child's question", "approval", "question", "approval"],
    ["Home's own work over a working child", "preparing", "working", "preparing"],
    ["no children", "waiting", null, "waiting"],
  ] as const)("%s", (_case, own, child, expected) => {
    expect(resolveHomeRowStatus(own, child)).toBe(expected);
  });
});

describe("Home row activity", () => {
  const before = "2026-06-01T01:00:00Z";
  const after = "2026-06-01T01:10:00Z";
  const home = makeThreadFixture({ id: ThreadId.make("home:a"), lastVisitedAt: before });
  const ref = { environmentId: home.environmentId, threadId: home.id };
  const question = makeThreadFixture({
    id: ThreadId.make("home-launched:a"),
    hasPendingUserInput: true,
    pendingUserInputAt: before,
    updatedAt: after,
  });

  it("shows the count when a subagent question has no known ask time", () => {
    const child = {
      ...question,
      pendingUserInputAt: null,
      hasPendingUserInput: false,
      pendingSubagentRequest: "user_input" as const,
    };
    const summary = homeRowSummary(home, selectHomeChildren([child], ref), undefined, false);
    expect(summary).toMatchObject({ status: "input", since: null });
    expect(homeRowLines(summary, "", false)[0]!.parts.map((p) => p.text)).toEqual(["1 needs you"]);
  });

  it("times the oldest question until an approval joins, and keeps Home's own question first", () => {
    const questions = [
      question,
      { ...question, id: ThreadId.make("home-launched:b"), pendingUserInputAt: after },
    ];
    const asked = homeRowSummary(home, selectHomeChildren(questions, ref), undefined, false);
    expect(asked).toMatchObject({ status: "input", needs: 2, since: before });
    const narrow = homeRowLines({ ...asked, running: 1, failed: 1 }, "3m", true);
    expect(narrow.slice(0, -1).map((line) => line.parts.map((part) => part.text))).toEqual([
      ["This device", "2 need you", "oldest 3m ago", "1 failed", "1 running"],
      ["This device", "2 need you", "oldest 3m ago", "1 failed"],
      ["This device", "2 need you", "oldest 3m", "1 failed"],
      ["This device", "2 need you", "1 failed"],
    ]);
    expect(narrow.at(-1)?.parts.map((item) => item.count ?? item.text)).toEqual([
      "This device",
      2,
      1,
    ]);
    const approval = makeThreadFixture({
      id: ThreadId.make("home-launched:c"),
      hasPendingApprovals: true,
      updatedAt: after,
    });
    const mixed = selectHomeChildren([...questions, approval], ref);
    const needs = homeRowSummary(home, mixed, undefined, false);
    expect(needs).toMatchObject({ status: "approval", needs: 3, since: null });
    expect(homeRowLines(needs, "", false)[0]!.parts.map((p) => p.text)).toEqual(["3 need you"]);
    expect(
      homeRowSummary(
        { ...home, hasPendingUserInput: true, pendingUserInputAt: after },
        mixed,
        undefined,
        false,
      ),
    ).toMatchObject({ status: "input", since: after });
    expect(homeRowSummary(home, mixed, undefined, true)).toMatchObject({
      status: "offline",
      since: home.updatedAt,
    });
  });

  it("counts results since the Home visit without giving Home a Done status for its children's work", () => {
    const run = {
      runId: RunId.make("child-run"),
      status: "completed" as const,
      startedAt: before,
      requestedAt: before,
      completedAt: after,
      assistantMessageId: null,
    };
    const done = makeThreadFixture({
      id: ThreadId.make("home-launched:done"),
      runtime: null,
      latestRun: run,
    });
    const failed = makeThreadFixture({
      id: ThreadId.make("home-launched:failed"),
      runtime: null,
      latestRun: { ...run, status: "failed" },
    });
    const results = selectHomeChildren([done, failed], ref);
    const opened = { ...home, opens: { openedAt: Date.parse(after), score: 1, picks: [] } };
    expect(homeRowSummary(opened, results, before, false)).toMatchObject({
      failed: 0,
      finished: 0,
    });
    expect(homeRowSummary(home, results, after, false)).toMatchObject({
      status: "ready",
      failed: 1,
      finished: 1,
    });
    const idle = homeRowSummary({ ...home, lastVisitedAt: after }, results, before, false);
    expect(idle).toMatchObject({ failed: 0, finished: 0 });
    expect(homeRowLines(idle, "3h", true)[0]!.parts.map((p) => p.text)).toEqual([
      "This device",
      "Idle 3h",
    ]);
    expect(homeRowLines(idle, "3h", false)[0]!.parts.map((p) => p.text)).toEqual(["Idle 3h"]);
    expect(homeRowSummary({ ...home, latestRun: run }, results, undefined, false).status).toBe(
      "done",
    );
    const busy = homeRowSummary(
      home,
      selectHomeChildren([question, failed, done], ref),
      undefined,
      false,
    );
    expect(homeRowLines(busy, "3m", true)[0]!.parts.map((p) => p.text)).toEqual([
      "This device",
      "Asked 3m ago",
      "1 failed",
    ]);
  });
});
