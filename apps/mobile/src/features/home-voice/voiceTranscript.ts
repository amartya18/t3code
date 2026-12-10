import { turnItemIsWorkspacePreparation } from "@t3tools/client-runtime/state/turn-item-presentation";

import type {
  ThreadFeedActivity,
  ThreadFeedEntry,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { withoutEndCall } from "./endCall";
import { readPeerUpdate } from "./homeUpdates";
import { heardSplit, withoutVoiceNotes } from "./voiceNote";
import type { VoiceSpeechState } from "./voiceSpeechTypes";

export type TranscriptSpeech = Pick<VoiceSpeechState, "own" | "playback">;

export interface TranscriptMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly createdAtMs: number;
}

export type TranscriptLine =
  | { readonly id: string; readonly kind: "agent"; readonly text: string; readonly unheard: string }
  | { readonly id: string; readonly kind: "user"; readonly text: string }
  | { readonly id: string; readonly kind: "peerReply"; readonly name: string }
  | {
      readonly id: string;
      readonly kind: "peerNote";
      readonly name: string;
      readonly text: string;
    }
  | { readonly id: string; readonly kind: "tool"; readonly activity: ThreadFeedActivity };

function agentLine(id: string, text: string, speech: TranscriptSpeech | null): TranscriptLine | [] {
  const playback = speech === null ? { kind: "whole" as const } : speech.playback.get(id);
  switch (playback?.kind) {
    case "whole":
      return { id, kind: "agent", text, unheard: "" };
    case "cut": {
      const { heard, unheard } = heardSplit(text, playback.heard);
      return { id, kind: "agent", text: heard, unheard };
    }
    case "playing":
      if (playback.started === 0) return [];
      return { id, kind: "agent", text: heardSplit(text, playback.started).heard, unheard: "" };
    case undefined:
      return [];
  }
}

function messageLine(
  message: TranscriptMessage,
  speech: TranscriptSpeech | null,
): TranscriptLine | [] {
  const { id, role } = message;
  const text = (role === "assistant" ? withoutEndCall : withoutVoiceNotes)(message.text).trim();
  if (text === "" || role === "system") return [];
  if (role === "assistant") return agentLine(id, text, speech);
  const update = readPeerUpdate(text);
  return update === null ? { id, kind: "user", text } : { id, ...update };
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
  messages: ReadonlyArray<TranscriptMessage>,
  tools: ReadonlyArray<ThreadFeedActivity>,
  speech: TranscriptSpeech | null,
): ReadonlyArray<TranscriptLine> {
  const own = speech?.own ?? null;
  const happened = [
    ...messages.map((message) => ({
      atMs: message.createdAtMs,
      line: message.id === own?.messageId ? [] : messageLine(message, speech),
    })),
    ...tools.map((activity) => ({
      atMs: Date.parse(activity.createdAt),
      line: { id: activity.id, kind: "tool" as const, activity },
    })),
  ].sort((left, right) => left.atMs - right.atMs);
  return [
    ...happened.flatMap(({ line }) => line),
    ...(own === null ? [] : [{ id: own.messageId, kind: "user" as const, text: own.text }]),
  ];
}
