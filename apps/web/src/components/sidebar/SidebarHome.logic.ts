import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { HomeChildAttention } from "@t3tools/client-runtime/state/home-children";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { SidebarThreadStatus } from "../Sidebar.logic";

export function resolveHomeRowStatus(
  own: SidebarThreadStatus,
  child: HomeChildAttention | null,
): SidebarThreadStatus {
  if (own === "approval" || own === "input") return own;
  if (child === "approval") return "approval";
  if (child === "question") return "input";
  if (own === "request" || own === "preparing" || own === "working") return own;
  if (child === "working") return "working";
  return own;
}

/** The current Home thread has its own fixed row, so the thread list leaves it out. */
export function withoutHomeThread<
  T extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(threads: readonly T[], homeThreadKey: string | null): readonly T[] {
  if (homeThreadKey === null) return threads;
  return threads.filter(
    (thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) !== homeThreadKey,
  );
}
