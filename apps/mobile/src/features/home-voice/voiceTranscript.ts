import { turnItemIsWorkspacePreparation } from "@t3tools/client-runtime/state/turn-item-presentation";

import type { ThreadFeedActivity, ThreadFeedEntry } from "../../lib/threadActivity";
import { withoutCallBrief } from "./callBrief";
import { withoutEndCall } from "./endCall";
import { HOME_UPDATE } from "./homeUpdates";
import { heardSplit, withoutVoiceNote } from "./voiceNote";
import type { OwnLine, ReplyShown } from "./voiceSpeech";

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
    message.role === "assistant"
      ? withoutEndCall(message.text)
      : withoutVoiceNote(withoutCallBrief(message.text))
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

export function voiceTranscript(
  sent: ReadonlyArray<SentTranscriptMessage>,
  tools: ReadonlyArray<ThreadFeedActivity>,
  queued: ReadonlyArray<TranscriptMessage>,
  speech: TranscriptSpeech | null,
  opener: string | null = null,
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
    opener === null
      ? null
      : { id: "call-opener", kind: "agent" as const, text: opener, unheard: "" },
    ...happened.map((entry) => entry.line),
    ...queued
      .filter((message) => !shownIds.has(message.id))
      .map((message) => lineFor(message, speech)),
    own === null ? null : { id: own.messageId, kind: "user" as const, text: own.text },
  ].filter((line) => line !== null);
  return lines;
}
