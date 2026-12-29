import {
  homeRequestKey,
  homeResultThread,
  isHomeMain,
  isHomeMainAssistantVisible,
} from "@t3tools/client-runtime/state/home";
import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  createHomeTimeMarksCache,
  homeToday,
  type HomeTimedItem,
} from "@t3tools/client-runtime/state/home-time";
import { isHomeThreadId } from "@t3tools/contracts/home";
import { type EnvironmentId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { useState, useSyncExternalStore } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import type { WorkLogEntry } from "../../session-logic";
import type { MessagesTimelineRow, TimelineLatestRun } from "../chat/MessagesTimeline.logic";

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

function homeTextingRows(
  rows: MessagesTimelineRow[],
  latestRun: TimelineLatestRun | null,
): MessagesTimelineRow[] {
  const seen = new Set<string>();
  const resultThreads = new Map<RunId, ScopedThreadRef>();
  return rows.flatMap((row, index): Array<MessagesTimelineRow> => {
    if (row.kind === "work") {
      const kept = row.groupedEntries.filter((entry) => {
        const item = entry.projectedItem?.item;
        const resultThread = homeResultThread(item);
        if (resultThread && item?.runId) resultThreads.set(item.runId, resultThread);
        if (!isTextingEntry(entry)) return false;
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
      const previous = rows[index - 1];
      const notice =
        previous?.kind === "work" && previous.groupedEntries.length === 1
          ? previous.groupedEntries[0]?.projectedItem?.item
          : undefined;
      if (!isHomeMainAssistantVisible(row.message, row.projectedItem?.item, latestRun, notice))
        return [];
      const { runId } = row.message;
      return [
        {
          ...row,
          showAssistantMeta: false,
          showAssistantCopyButton: false,
          mediaThread: runId ? resultThreads.get(runId) : undefined,
        },
      ];
    }
    if (row.kind === "event" && REQUEST_CARDS.has(row.projectedItem.item.type)) return [row];
    return TEXTING_ROWS.has(row.kind) ? [row] : [];
  });
}

/** Main's own replies and the user's messages; other messages keep the regular row. */
export const isHomeBubbleRow = (
  row: MessagesTimelineRow,
): row is Extract<MessagesTimelineRow, { kind: "message" }> =>
  row.kind === "message" &&
  (row.message.role === "assistant" ||
    (row.message.role === "user" && row.message.createdBy === "user"));

const homeTimedItems = (rows: ReadonlyArray<MessagesTimelineRow>) =>
  rows.flatMap((row): HomeTimedItem[] => {
    if (row.kind === "message")
      return isHomeBubbleRow(row) ? [{ id: row.message.id, createdAt: row.message.createdAt }] : [];
    if (row.kind !== "work") return [];
    return row.groupedEntries.flatMap((entry) => {
      const item = entry.projectedItem?.item;
      return item?.type === "notification" && item.source.kind === "home"
        ? [{ id: item.id, createdAt: entry.createdAt }]
        : [];
    });
  });

/** A hook so React Compiler memoizes the filter, which its caller's component cannot. */
export function useHomeTextingRows(
  environmentId: EnvironmentId,
  threadId: ThreadId | undefined,
  rows: MessagesTimelineRow[],
  latestRun: TimelineLatestRun | null,
) {
  const texting = useHomeTexting(environmentId, threadId);
  const [timeMarks] = useState(createHomeTimeMarksCache);
  const today = useSyncExternalStore(minuteTick.subscribe, homeToday, homeToday);
  const locale = useFormattingLocale();
  if (texting) {
    const shownRows = homeTextingRows(rows, latestRun);
    return { texting, shownRows, marks: timeMarks(homeTimedItems(shownRows), today, locale) };
  }
  if (!threadId || !isHomeThreadId(threadId)) return { texting, shownRows: rows, marks: null };
  const notices = new Set<string>();
  const shownRows = rows.filter((row) => {
    if (row.kind === "work") {
      for (const entry of row.groupedEntries) {
        const item = entry.projectedItem?.item;
        if (item?.type === "notification" && item.source.kind === "home" && item.runId)
          notices.add(item.runId);
      }
    }
    if (row.kind !== "message") return true;
    const { message } = row;
    return !(
      message.role === "assistant" &&
      message.runId &&
      notices.has(message.runId) &&
      !message.streaming &&
      !message.text.trim() &&
      !message.attachments?.length
    );
  });
  return { texting, shownRows, marks: null };
}
