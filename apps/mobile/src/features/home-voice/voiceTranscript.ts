import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { turnItemIsWorkspacePreparation } from "@t3tools/client-runtime/state/turn-item-presentation";

import type {
  ThreadFeedActivity,
  ThreadFeedEntry,
} from "@t3tools/client-runtime/work-log/thread-feed";
import * as DateTime from "effect/DateTime";
import { withoutEndCall } from "./endCall";
import { relaySender } from "./groupVoiceRelays";
import { readPeerUpdate } from "./homeUpdates";
import { heardSplit, withoutVoiceNotes } from "./voiceNote";
import type { PlaybackRecord } from "./voicePlayback";
import type { ReplyPlayback, VoiceSpeechState } from "./voiceSpeechTypes";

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
  | {
      readonly id: string;
      readonly kind: "peerReply" | "peerNote";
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
      return {
        id,
        kind: "agent",
        text: heard,
        unheard: heard === "" && unheard === "" ? text : unheard,
      };
    }
    case "playing":
      if (playback.started === 0) return [];
      return { id, kind: "agent", text: heardSplit(text, playback.started).heard, unheard: "" };
    case undefined:
      return [];
  }
}

const JOINED_UPDATE = /\n\n(?=\[[^\]\n]+ update\] )/;

const SAVED_THINKING = /%3Athinking%3A\d+$/;

export function voiceMessages({
  messages,
  turnItems,
}: Pick<
  OrchestrationV2ThreadProjection,
  "messages" | "turnItems"
>): ReadonlyArray<TranscriptMessage> {
  const hidden = new Set<string>();
  for (const [index, item] of turnItems.entries()) {
    if (item.type !== "dynamic_tool" || item.toolName !== "ToolSearch") continue;
    const previous = turnItems[index - 1];
    if (
      previous?.type === "assistant_message" &&
      previous.runId === item.runId &&
      SAVED_THINKING.test(previous.messageId)
    ) {
      hidden.add(previous.messageId);
    }
  }
  return messages.flatMap(({ id, role, text, createdAt, notification }) =>
    notification === undefined && !hidden.has(id)
      ? { id, role, text, createdAtMs: DateTime.toEpochMillis(createdAt) }
      : [],
  );
}

function messageLines(
  message: TranscriptMessage,
  speech: TranscriptSpeech | null,
): ReadonlyArray<TranscriptLine> {
  const { id, role } = message;
  const text = (role === "assistant" ? withoutEndCall : withoutVoiceNotes)(message.text).trim();
  if (text === "" || role === "system") return [];
  if (role === "assistant") return [agentLine(id, text, speech)].flat();
  if (readPeerUpdate(text) === null) return [{ id, kind: "user", text }];
  return text.split(JOINED_UPDATE).flatMap((part, index) => {
    const update = readPeerUpdate(part);
    return update === null ? [] : { id: index === 0 ? id : `${id}:${index}`, ...update };
  });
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

type Timed<Line> = { readonly atMs: number; readonly line: Line };

const inTimeOrder = <Line>(lines: Array<Timed<Line>>) =>
  lines.sort((left, right) => left.atMs - right.atMs).map(({ line }) => line);

function happened(
  messages: ReadonlyArray<TranscriptMessage>,
  tools: ReadonlyArray<ThreadFeedActivity>,
  speech: TranscriptSpeech | null,
): Array<Timed<TranscriptLine>> {
  const own = speech?.own ?? null;
  return [
    ...messages.flatMap((message) =>
      message.id === own?.messageId
        ? []
        : messageLines(message, speech).map((line) => ({ atMs: message.createdAtMs, line })),
    ),
    ...tools.map((activity) => ({
      atMs: Date.parse(activity.createdAt),
      line: { id: activity.id, kind: "tool" as const, activity },
    })),
  ];
}

export function voiceTranscript(
  messages: ReadonlyArray<TranscriptMessage>,
  tools: ReadonlyArray<ThreadFeedActivity>,
  speech: TranscriptSpeech | null,
): ReadonlyArray<TranscriptLine> {
  const own = speech?.own ?? null;
  return [
    ...inTimeOrder(happened(messages, tools, speech)),
    ...(own === null ? [] : [{ id: own.messageId, kind: "user" as const, text: own.text }]),
  ];
}

type HomeLine = {
  readonly id: string;
  readonly kind: "home";
  readonly name: string;
  readonly text: string;
};

export type CallLine = TranscriptLine | HomeLine;

export interface HomeMessage extends TranscriptMessage {
  readonly runId: RunId | null;
  readonly createdBy?: string | undefined;
  readonly linkedSender?: unknown;
  readonly senderThreadId?: ThreadId | undefined;
  readonly notification?: unknown;
}

function recordedSpeech(
  messages: ReadonlyArray<TranscriptMessage>,
  record: PlaybackRecord | null,
): TranscriptSpeech | null {
  if (record === null) return null;
  const playback = new Map(
    messages.map(({ id }): [string, ReplyPlayback] => {
      const heard = record.replies[id] ?? 0;
      return [id, heard === "whole" ? { kind: "whole" } : { kind: "cut", heard, reported: true }];
    }),
  );
  return { own: null, playback };
}

export function callTranscript(
  call: {
    readonly threadId: ThreadId;
    readonly messages: ReadonlyArray<TranscriptMessage>;
    readonly tools: ReadonlyArray<ThreadFeedActivity>;
  },
  home: ReadonlyArray<HomeMessage>,
  record: PlaybackRecord | null,
): ReadonlyArray<CallLine> {
  const relayAt = new Map<RunId, number>();
  for (const message of home) {
    if (message.runId === null || relaySender(message) !== call.threadId) continue;
    relayAt.set(
      message.runId,
      Math.min(relayAt.get(message.runId) ?? Infinity, message.createdAtMs),
    );
  }
  const answers = home.flatMap(
    ({ id, role, text, runId, createdAtMs, notification }): Timed<HomeLine> | [] => {
      const askedAt = runId === null ? undefined : relayAt.get(runId);
      const answer = text.trim();
      return role === "assistant" &&
        notification === undefined &&
        answer !== "" &&
        askedAt !== undefined &&
        createdAtMs >= askedAt
        ? { atMs: createdAtMs, line: { id, kind: "home", name: "Home", text: answer } }
        : [];
    },
  );
  const answered = new Set(answers.map(({ line }) => line.text));
  const speech = recordedSpeech(call.messages, record);
  const said = happened(call.messages, call.tools, speech).flatMap(
    ({ atMs, line }): Timed<CallLine> | [] => {
      if (line.kind !== "peerReply") return { atMs, line };
      return answered.has(line.text)
        ? []
        : { atMs, line: { id: line.id, kind: "home", name: line.name, text: line.text } };
    },
  );
  return inTimeOrder([...said, ...answers]);
}
