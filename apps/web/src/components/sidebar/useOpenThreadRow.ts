import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { resolveThreadRowOpenTarget } from "@t3tools/client-runtime/state/thread-search";
import { useStableCallback } from "../../hooks/useStableCallback";

/** The highlighted row stands for an open subagent too, so clicking it goes back to its own thread. */
export function useOpenThreadRow(
  navigateToThread: (threadRef: ScopedThreadRef) => void,
  routeRowThreadKey: string | null,
  threads: Parameters<typeof resolveThreadRowOpenTarget>[1],
) {
  return useStableCallback((threadRef: ScopedThreadRef) =>
    navigateToThread(
      scopedThreadKey(threadRef) === routeRowThreadKey
        ? threadRef
        : resolveThreadRowOpenTarget(threadRef, threads),
    ),
  );
}
