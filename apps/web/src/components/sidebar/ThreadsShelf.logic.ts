import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { SidebarListItem, SidebarSection } from "../Sidebar.logic";

type ShelfThread = { readonly environmentId: EnvironmentId; readonly id: ThreadId };

const shelfThreadKey = (thread: ShelfThread) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const isShelfSection = (section: SidebarSection) => section === "pinned" || section === "active";

export function shelveThreadItems(
  items: readonly SidebarListItem[],
  shelf: {
    readonly expanded: boolean;
    readonly showHeader: boolean;
    readonly routeRowThreadKey: string | null;
  },
): readonly SidebarListItem[] {
  if (items.length === 0) return items;
  const rows = shelf.expanded
    ? items
    : items.filter(
        (item) =>
          item.kind !== "thread" ||
          !isShelfSection(item.section) ||
          item.key === shelf.routeRowThreadKey,
      );
  return shelf.showHeader ? [{ kind: "marker", marker: "threads-header" }, ...rows] : rows;
}

export function shelveDropTarget<Target extends { readonly section: SidebarSection }>(
  target: Target | null,
  expanded: boolean,
): Target | null {
  return expanded || target?.section === "settled" ? target : null;
}

export function closeThreadsShelf<
  Thread extends ShelfThread,
  Folder extends { readonly threads: readonly Thread[] },
>(input: {
  readonly pinnedThreads: readonly Thread[];
  readonly activeThreads: readonly Thread[];
  readonly projectFolders: readonly Folder[] | null;
  readonly orderedThreadKeys: readonly string[];
  readonly threadByKey: ReadonlyMap<string, Thread>;
  readonly routeRowThreadKey: string | null;
}) {
  const hidden = new Set(
    [...input.pinnedThreads, ...input.activeThreads]
      .map(shelfThreadKey)
      .filter((key) => key !== input.routeRowThreadKey),
  );
  return {
    projectFolders:
      input.projectFolders?.flatMap((folder) => {
        const threads = folder.threads.filter((thread) => !hidden.has(shelfThreadKey(thread)));
        return threads.length === 0 ? [] : [{ ...folder, threads }];
      }) ?? null,
    orderedThreadKeys: input.orderedThreadKeys.filter((key) => !hidden.has(key)),
    threadByKey: new Map([...input.threadByKey].filter(([key]) => !hidden.has(key))),
  };
}
