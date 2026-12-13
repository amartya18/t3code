import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import type { WorkLogEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";

/** While an Orchestrator runs, Main shows only the conversation, its notices and errors. */
export function useHomeTexting(environmentId: EnvironmentId, threadId: ThreadId | undefined) {
  return useEnvironmentSettings(
    environmentId,
    (settings) =>
      settings.home.orchestratorThreadId !== null && settings.home.threadId === threadId,
  );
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

export function homeTextingRows(rows: MessagesTimelineRow[]): MessagesTimelineRow[] {
  return rows.flatMap((row): Array<MessagesTimelineRow> => {
    if (row.kind === "work") {
      const kept = row.groupedEntries.filter(isTextingEntry);
      if (kept.length === 0) return [];
      return [kept.length === row.groupedEntries.length ? row : { ...row, groupedEntries: kept }];
    }
    if (row.kind === "message" && row.message.role === "assistant") {
      return [{ ...row, showAssistantMeta: false, showAssistantCopyButton: false }];
    }
    if (row.kind === "event" && REQUEST_CARDS.has(row.projectedItem.item.type)) return [row];
    return TEXTING_ROWS.has(row.kind) ? [row] : [];
  });
}
