import { describe, expect, it } from "vite-plus/test";
import {
  resolveSidebarDropTarget,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "../Sidebar.logic";
import { shelveDropTarget, shelveThreadItems } from "./ThreadsShelf.logic";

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

describe("Threads shelf", () => {
  it("keeps Pinned first below the Threads header, and drops only into Settled while it is collapsed", () => {
    const listed = [marker("threads-header"), ...items];
    const dropTarget = (activeKey: string, overId: string, expanded = true) =>
      shelveDropTarget(resolveSidebarDropTarget(listed, activeKey, overId), expanded);
    expect(dropTarget("a1", "p1")).toEqual({
      section: "pinned",
      pinnedOrder: ["a1", "p1"],
      activeOrder: ["a2"],
    });
    expect(dropTarget("p1", "a2")?.section).toBe("active");
    expect(dropTarget("a1", "p1", false)).toBeNull();
    expect(dropTarget("p1", "a2", false)).toBeNull();
    expect(dropTarget("a1", "s1", false)?.section).toBe("settled");
  });

  it("lists only the open thread of Pinned and Active while it is collapsed", () => {
    const shelved = shelveThreadItems(items, {
      expanded: false,
      showHeader: true,
      routeRowThreadKey: "a2",
    });
    expect(shelved.map((item) => (item.kind === "thread" ? item.key : item.marker))).toEqual([
      "threads-header",
      "pinned-header",
      "pinned-divider",
      "a2",
      "working-header",
      "w1",
      "settled-header",
      "s1",
    ]);
  });
});
