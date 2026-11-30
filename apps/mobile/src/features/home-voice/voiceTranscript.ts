import { turnItemIsWorkspacePreparation } from "@t3tools/client-runtime/state/turn-item-presentation";

import type { ThreadFeedActivity, ThreadFeedEntry } from "../../lib/threadActivity";
import { withoutEndCall } from "./endCall";
import { HOME_UPDATE } from "./homeUpdates";
import { heardSplit, withoutVoiceNote } from "./voiceNote";
import type { OwnLine, ReplyShown } from "./voiceSpeech";

/** What the transcript takes from the speech session; null when this build has no voice. */
export interface TranscriptSpeech {
  readonly own: OwnLine | null;
  readonly shown: ReadonlyMap<string, ReplyShown>;
}

export interface TranscriptMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
}

export interface SentTranscriptMessage extends TranscriptMessage {
  readonly createdAtMs: number;
}

export type TranscriptLine =
  /** `text` is what Amar heard of the reply, `unheard` the rest. */
  | { readonly id: string; readonly kind: "agent"; readonly text: string; readonly unheard: string }
  | { readonly id: string; readonly kind: "user"; readonly text: string }
  | { readonly id: string; readonly kind: "homeReply" }
  | { readonly id: string; readonly kind: "homeNote"; readonly text: string }
  | { readonly id: string; readonly kind: "tool"; readonly activity: ThreadFeedActivity };

const HOME_REPLY = "Home replied:";

function lineFor(
  message: TranscriptMessage,
  speech: TranscriptSpeech | null,
): TranscriptLine | null {
  const text = (
    message.role === "assistant" ? withoutEndCall(message.text) : withoutVoiceNote(message.text)
  ).trim();
  if (text === "" || message.role === "system") return null;
  if (message.role === "assistant") {
    const shown: ReplyShown | undefined =
      speech === null ? { kind: "whole" } : speech.shown.get(message.id);
    if (shown === undefined) return null;
    if (shown.kind === "cut") {
      const split = heardSplit(text, shown.heard);
      return { id: message.id, kind: "agent", text: split.heard, unheard: split.unheard };
    }
    return {
      id: message.id,
      kind: "agent",
      text: shown.kind === "whole" ? text : shown.text,
      unheard: "",
    };
  }
  if (text.startsWith(HOME_UPDATE)) {
    const note = text.slice(HOME_UPDATE.length).trim();
    return note.startsWith(HOME_REPLY)
      ? { id: message.id, kind: "homeReply" }
      : { id: message.id, kind: "homeNote", text: note };
  }
  return { id: message.id, kind: "user", text };
}

/** The agent's own tool calls as the thread's work log builds them, without its thinking or T3's setup. */
export function voiceToolCalls(
  feed: ReadonlyArray<ThreadFeedEntry>,
): ReadonlyArray<ThreadFeedActivity> {
  return feed.flatMap((entry) =>
    entry.type === "activity-group"
      ? entry.activities.filter(
          ({ toolLike, projectedItem: { item } }) =>
            toolLike && item.type !== "reasoning" && !turnItemIsWorkspacePreparation(item),
        )
      : [],
  );
}

/**
 * The call screen's lines: sent messages and the agent's tool calls in the order they happened,
 * then any messages still waiting in the outbox, then Amar's own line, which stands in for its
 * outbox and thread copies until the thread has it. A reply shows as far as the voice has spoken it.
 */
export function voiceTranscript(
  sent: ReadonlyArray<SentTranscriptMessage>,
  tools: ReadonlyArray<ThreadFeedActivity>,
  queued: ReadonlyArray<TranscriptMessage>,
  speech: TranscriptSpeech | null,
): ReadonlyArray<TranscriptLine> {
  const own = speech?.own ?? null;
  const shownIds = new Set([...sent.map((message) => message.id), own?.messageId]);
  const happened = [
    ...sent
      .filter((message) => message.id !== own?.messageId)
      .map((message) => ({ atMs: message.createdAtMs, line: lineFor(message, speech) })),
    ...tools.map((activity) => ({
      atMs: Date.parse(activity.createdAt),
      line: { id: activity.id, kind: "tool" as const, activity },
    })),
  ].sort((left, right) => left.atMs - right.atMs);
  const lines = [
    ...happened.map((entry) => entry.line),
    ...queued
      .filter((message) => !shownIds.has(message.id))
      .map((message) => lineFor(message, speech)),
    own === null ? null : { id: own.messageId, kind: "user" as const, text: own.text },
  ].filter((line) => line !== null);
  return lines;
}
