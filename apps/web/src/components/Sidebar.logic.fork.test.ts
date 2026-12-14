import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  resolveHomeRowStatus,
  resolveSidebarDropTarget,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
  withoutHomeThread,
} from "./Sidebar.logic";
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
      withoutHomeThread(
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
