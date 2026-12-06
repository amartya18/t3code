import type { HomeView, LaunchedThread } from "./homeView";
import { speakable } from "./speakable";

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

type AttentionState = Extract<LaunchedThread["state"], "needsInput" | "failed">;

function attentionState(thread: LaunchedThread): AttentionState | null {
  return thread.state === "needsInput" || thread.state === "failed" ? thread.state : null;
}

const attentionKey = (thread: LaunchedThread, state: AttentionState) =>
  `${state}:${thread.key}:${thread.runId ?? ""}`;

export function startHomeUpdateCursor(view: HomeView, nowMs: number): HomeUpdateCursor {
  const seenAttention = new Set<string>();
  for (const thread of view.threads) {
    const state = attentionState(thread);
    if (state !== null) seenAttention.add(attentionKey(thread, state));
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
    const state = attentionState(thread);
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

export function renderPeerUpdate(update: HomeUpdate, name: string): string {
  const label = `[${name} update]`;
  switch (update.kind) {
    case "reply":
      return `${label} ${name} replied: ${update.text}`;
    case "needsInput":
      return `${label} "${update.title}" needs you.`;
    case "failed":
      return `${label} "${update.title}" failed.`;
  }
}

const UPDATE_LABEL = /^\[([^\]\n]+) update\] /;

export type PeerUpdateLine =
  | { readonly kind: "reply"; readonly name: string }
  | { readonly kind: "note"; readonly text: string };

export function readPeerUpdate(text: string): PeerUpdateLine | null {
  const label = UPDATE_LABEL.exec(text);
  if (label === null) return null;
  const name = label[1]!;
  const rest = text.slice(label[0].length);
  return rest.startsWith(`${name} replied:`)
    ? { kind: "reply", name }
    : { kind: "note", text: rest.trim() };
}
