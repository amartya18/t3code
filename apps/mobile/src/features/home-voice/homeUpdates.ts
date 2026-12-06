import type { Attention, HomeView, LaunchedThread } from "./homeView";
import { speakable } from "./speakable";

export const HOME_UPDATE = "[Home update]";

export type HomeUpdate =
  | { readonly kind: "reply"; readonly text: string }
  | { readonly kind: "needsInput"; readonly title: string }
  | { readonly kind: "failed"; readonly title: string };

export interface HomeUpdateCursor {
  readonly startedAtMs: number;
  readonly homeCursor: number;
  readonly seenAttention: ReadonlySet<string>;
}

const TITLE_CHARS = 80;

const attentionKey = (thread: LaunchedThread, state: Attention) =>
  `${state}:${thread.key}:${thread.runId ?? ""}`;

export function startHomeUpdateCursor(view: HomeView, nowMs: number): HomeUpdateCursor {
  const seenAttention = new Set<string>();
  for (const thread of view.threads) {
    if (thread.attention !== null) seenAttention.add(attentionKey(thread, thread.attention));
  }
  const newest = view.messages?.reduce((max, message) => Math.max(max, message.createdAtMs), 0);
  return { startedAtMs: nowMs, homeCursor: newest ?? nowMs, seenAttention };
}

export function diffHomeUpdates(
  view: HomeView,
  cursor: HomeUpdateCursor,
): { readonly updates: ReadonlyArray<HomeUpdate>; readonly cursor: HomeUpdateCursor } {
  const updates: Array<HomeUpdate> = [];
  let homeCursor = cursor.homeCursor;
  const unseen = view.messages?.filter((message) => message.createdAtMs > homeCursor) ?? [];
  if (!view.homeActive && unseen.length > 0 && unseen.every((message) => !message.streaming)) {
    homeCursor = Math.max(...unseen.map((message) => message.createdAtMs));
    for (const message of unseen) {
      if (message.role === "assistant" && message.text.trim() !== "") {
        updates.push({ kind: "reply", text: message.text });
      }
    }
  }

  const seenAttention = new Set(cursor.seenAttention);
  for (const thread of view.threads) {
    const state = thread.attention;
    if (state === null) continue;
    const key = attentionKey(thread, state);
    if (seenAttention.has(key)) continue;
    if (
      state === "failed" &&
      thread.finishedAtMs !== null &&
      thread.finishedAtMs < cursor.startedAtMs
    ) {
      continue;
    }
    seenAttention.add(key);
    updates.push({ kind: state, title: speakable(thread.title, TITLE_CHARS) });
  }

  return {
    updates,
    cursor:
      updates.length === 0 && homeCursor === cursor.homeCursor
        ? cursor
        : { ...cursor, homeCursor, seenAttention },
  };
}

export function renderHomeUpdate(update: HomeUpdate): string {
  switch (update.kind) {
    case "reply":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to the voice agent, which matches this English
      return `[Home update] Home replied: ${update.text}`;
    case "needsInput":
      return `[Home update] "${update.title}" needs you.`;
    case "failed":
      return `[Home update] "${update.title}" failed.`;
  }
}
