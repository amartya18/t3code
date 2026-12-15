import { homeRequestKey, isHomeMain } from "@t3tools/client-runtime/state/home";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import type { WorkLogEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";

/** While an Orchestrator runs, Main shows only the conversation, its notices and errors. */
export function useHomeTexting(environmentId: EnvironmentId, threadId: ThreadId | undefined) {
  return useEnvironmentSettings(environmentId, (settings) => isHomeMain(settings.home, threadId));
}

const isTextingEntry = (entry: WorkLogEntry) => {
  const item = entry.projectedItem?.item;
  return (
    (item?.type === "notification" && item.source.kind === "home") ||
    entry.itemType === "error" ||
    entry.itemType === "system_notice"
  );
};

const TEXTING_ROWS: ReadonlySet<MessagesTimelineRow["kind"]> = new Set([
  "message",
  "working",
  "proposed-plan",
  "html-render",
  "sent-message",
  "mcp-app",
]);

const REQUEST_CARDS: ReadonlySet<string> = new Set([
  "secret_request",
  "link_request",
  "feedback_request",
  "handoff_request",
]);

function homeTextingRows(rows: MessagesTimelineRow[]): MessagesTimelineRow[] {
  const seen = new Set<string>();
  return rows.flatMap((row): Array<MessagesTimelineRow> => {
    if (row.kind === "work") {
      const kept = row.groupedEntries.filter((entry) => {
        if (!isTextingEntry(entry)) return false;
        const item = entry.projectedItem?.item;
        if (item?.type !== "notification" || item.source.kind !== "home") return true;
        const key = homeRequestKey(item.source);
        if (!key) return true;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (kept.length === 0) return [];
      return [kept.length === row.groupedEntries.length ? row : { ...row, groupedEntries: kept }];
    }
    if (row.kind === "message" && row.message.role === "assistant") {
      if (!row.message.streaming && !row.message.text.trim() && !row.message.attachments?.length)
        return [];
      return [{ ...row, showAssistantMeta: false, showAssistantCopyButton: false }];
    }
    if (row.kind === "event" && REQUEST_CARDS.has(row.projectedItem.item.type)) return [row];
    return TEXTING_ROWS.has(row.kind) ? [row] : [];
  });
}

/** A hook so React Compiler memoizes the filter, which its caller's component cannot. */
export function useHomeTextingRows(
  environmentId: EnvironmentId,
  threadId: ThreadId | undefined,
  rows: MessagesTimelineRow[],
) {
  const texting = useHomeTexting(environmentId, threadId);
  return { texting, shownRows: texting ? homeTextingRows(rows) : rows };
}
