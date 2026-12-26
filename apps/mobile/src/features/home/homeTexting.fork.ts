import { useAtomValue } from "@effect/atom-react";
import {
  homeRequestKey,
  homeResultThread,
  isHomeMain,
  isHomeMainAssistantVisible,
} from "@t3tools/client-runtime/state/home";
import type {
  ThreadFeedEntry,
  ThreadFeedLatestRun,
} from "@t3tools/client-runtime/work-log/thread-feed";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HomeNoticeNotificationSource } from "@t3tools/contracts/homeNotice.fork";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { serverEnvironment } from "../../state/server";

export type HomeNotice = Extract<OrchestrationV2TurnItem, { type: "notification" }> & {
  source: HomeNoticeNotificationSource;
};

export const isHomeNotice = (item: OrchestrationV2TurnItem | undefined): item is HomeNotice =>
  item?.type === "notification" && item.source.kind === "home";

/** While an Orchestrator runs, Main shows only the conversation, its notices, errors and request cards. */
export function useHomeTexting(environmentId: EnvironmentId, threadId: ThreadId) {
  const home = useAtomValue(serverEnvironment.settingsValueAtom(environmentId))?.home;
  return home !== undefined && isHomeMain(home, threadId);
}

const TEXTING_ITEMS: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "error",
  "system_notice",
  "proposed_plan",
  "secret_request",
  "link_request",
  "feedback_request",
  "handoff_request",
]);

const keepsActivity = (activity: { projectedItem: { item: OrchestrationV2TurnItem } }) =>
  isHomeNotice(activity.projectedItem.item) || TEXTING_ITEMS.has(activity.projectedItem.item.type);

const textingEntries = (
  feed: ReadonlyArray<ThreadFeedEntry>,
  latestRun: ThreadFeedLatestRun | null,
) => {
  const requests = new Set<string>();
  const resultThreads = new Map<RunId, ScopedThreadRef>();
  return feed.flatMap((entry, index): Array<ThreadFeedEntry> => {
    if (entry.type === "message" && entry.message.role === "assistant") {
      const previous = feed[index - 1];
      const notice =
        previous?.type === "activity-group" && previous.activities.length === 1
          ? previous.activities[0]?.projectedItem.item
          : undefined;
      if (
        !isHomeMainAssistantVisible(
          entry.message,
          entry.message.projectedItem?.item,
          latestRun,
          notice,
        )
      )
        return [];
      const { runId, text } = entry.message;
      const mediaThread = runId && text.includes("![") ? resultThreads.get(runId) : undefined;
      if (mediaThread) return [{ ...entry, mediaThread }];
    }
    if (entry.type !== "activity-group") return [entry];
    const first = entry.activities[0]?.projectedItem.item;
    const resultThread = homeResultThread(first);
    if (resultThread && first?.runId) resultThreads.set(first.runId, resultThread);
    if (isHomeNotice(first)) {
      const key = homeRequestKey(first.source);
      if (key !== undefined) {
        if (requests.has(key)) return [];
        requests.add(key);
      }
    }
    const kept = entry.activities.filter(keepsActivity);
    if (kept.length === 0) return [];
    return [kept.length === entry.activities.length ? entry : { ...entry, activities: kept }];
  });
};

export function useHomeTextingFeed(
  feed: ReadonlyArray<ThreadFeedEntry>,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  latestRun: ThreadFeedLatestRun | null,
): ReadonlyArray<ThreadFeedEntry> {
  return useHomeTexting(environmentId, threadId) ? textingEntries(feed, latestRun) : feed;
}
