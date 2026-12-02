import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { resolveSidebarDropTarget, type SidebarListItem } from "../Sidebar.logic";
import { SidebarSectionHeader } from "./SidebarListMarkers";
import { closeThreadsShelf, shelveDropTarget, shelveThreadItems } from "./ThreadsShelf.logic";

const THREADS_SHELF_EXPANDED_KEY = "t3code:sidebar:threads-expanded";

type ShelvedSidebarThreads<Folder> = {
  readonly pinnedThreads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly projectFolders: readonly Folder[] | null;
  readonly orderedThreadKeys: readonly string[];
  readonly threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
};

export function useThreadsShelf<
  Folder extends { readonly threads: readonly EnvironmentThreadShell[] },
  SidebarThreads extends ShelvedSidebarThreads<Folder>,
>(
  routeRowThreadKey: string | null,
  sidebarThreads: SidebarThreads & ShelvedSidebarThreads<Folder>,
) {
  const [expanded, setExpanded] = useLocalStorage(THREADS_SHELF_EXPANDED_KEY, true, Schema.Boolean);
  const { pinnedThreads, activeThreads, projectFolders } = sidebarThreads;
  const hasProjectFolders = projectFolders !== null && projectFolders.length > 0;
  const count = pinnedThreads.length + activeThreads.length;
  const threadsShelf = {
    expanded,
    hasProjectFolders,
    count,
    toggle: () => setExpanded((value) => !value),
    listItems: (items: readonly SidebarListItem[]) =>
      shelveThreadItems(items, {
        expanded,
        showHeader: count > 0 || hasProjectFolders,
        routeRowThreadKey,
      }),
    dropTarget: (items: readonly SidebarListItem[], activeKey: string, overId: string) =>
      shelveDropTarget(resolveSidebarDropTarget(items, activeKey, overId), expanded),
  };
  return {
    ...sidebarThreads,
    ...(expanded ? null : closeThreadsShelf({ ...sidebarThreads, routeRowThreadKey })),
    threadsShelf,
  };
}

export type ThreadsShelf = ReturnType<typeof useThreadsShelf>["threadsShelf"];

export function ThreadsShelfHeader(props: { shelf: ThreadsShelf }) {
  const gt = useGT();
  return (
    <SidebarSectionHeader
      marker="threads-header"
      label={gt("Threads", { $context: "thread list section" })}
      count={props.shelf.count}
      toggle={{ expanded: props.shelf.expanded, onToggle: props.shelf.toggle }}
    />
  );
}
