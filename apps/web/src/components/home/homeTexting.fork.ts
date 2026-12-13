import { type EnvironmentId, isHomeThreadId, type ThreadId } from "@t3tools/contracts";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import type { WorkLogEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";

/** While an Orchestrator runs, Main shows only the conversation and its notices. */
export function useHomeTexting(environmentId: EnvironmentId, threadId: ThreadId | undefined) {
  const orchestrating = useEnvironmentSettings(
    environmentId,
    (settings) => settings.home.orchestratorThreadId !== null,
  );
  return threadId !== undefined && isHomeThreadId(threadId) && orchestrating;
}

const isHomeNoticeEntry = (entry: WorkLogEntry) => {
  const item = entry.projectedItem?.item;
  return item?.type === "notification" && item.source.kind === "home";
};

const TEXTING_ROWS: ReadonlySet<MessagesTimelineRow["kind"]> = new Set([
  "message",
  "working",
  "proposed-plan",
  "html-render",
  "sent-message",
  "mcp-app",
]);

export function homeTextingRows(rows: MessagesTimelineRow[]): MessagesTimelineRow[] {
  return rows.flatMap((row): Array<MessagesTimelineRow> => {
    if (row.kind === "work") {
      const notices = row.groupedEntries.filter(isHomeNoticeEntry);
      if (notices.length === 0) return [];
      return [
        notices.length === row.groupedEntries.length ? row : { ...row, groupedEntries: notices },
      ];
    }
    if (row.kind === "message" && row.message.role === "assistant") {
      return [{ ...row, showAssistantMeta: false, showAssistantCopyButton: false }];
    }
    return TEXTING_ROWS.has(row.kind) ? [row] : [];
  });
}
