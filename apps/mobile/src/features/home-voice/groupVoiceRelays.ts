import type { RunId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import * as DateTime from "effect/DateTime";

import type {
  ThreadFeedActivity,
  ThreadFeedEntry,
  ThreadFeedMessage,
} from "@t3tools/client-runtime/work-log/thread-feed";

export const VOICE_THREAD_TAG = "voice";

export interface VoiceCallCard {
  readonly voiceThreadId: ThreadId;
  readonly requests: number;
  readonly relayTimes: ReadonlyArray<number>;
  /** When the call's newest line landed: the card sits there in Home's feed. */
  readonly at: string;
  readonly preview: { readonly home: boolean; readonly text: string };
}

// The card rides on its first relay's message: Home's feed presentation only passes feed entries through.
const cards = new WeakMap<ThreadFeedMessage, VoiceCallCard>();

export function voiceCallCard(message: ThreadFeedMessage): VoiceCallCard | undefined {
  return cards.get(message);
}

export function relaySender(message: {
  readonly role: string;
  readonly createdBy?: string | undefined;
  readonly linkedSender?: unknown;
  readonly senderThreadId?: ThreadId | undefined;
}): ThreadId | undefined {
  const fromAgent =
    message.role === "user" && message.createdBy === "agent" && message.linkedSender === undefined;
  return fromAgent ? message.senderThreadId : undefined;
}

/** The voice thread's own span, so the card and the call's page agree; relays or messages stand in without it. */
export function callSpan(shell: EnvironmentThreadShell | null, fallbackMs: ReadonlyArray<number>) {
  const latest = shell?.source.latestVisibleMessage;
  const times =
    shell === null
      ? fallbackMs
      : [
          Date.parse(shell.createdAt),
          ...(latest ? [DateTime.toEpochMillis(latest.updatedAt)] : []),
        ];
  const startMs = Math.min(...times);
  return { startMs, minutes: Math.max(1, Math.ceil((Math.max(...times) - startMs) / 60_000)) };
}

const VOICE_PREFIX = /^[^:\n]{1,40} \(voice\):\s*/;
const MARKDOWN_LINK = /\[([^\]]*)\]\([^)]*\)/g;
const LINE_MARK = /^(?:#{1,6}\s+|[-*+>]\s+)/;
const INLINE_MARKS = /\*\*|__|[`~]/g;

const plainLine = (text: string) =>
  (text.split("\n", 1)[0] ?? "")
    .replace(MARKDOWN_LINK, "$1")
    .trim()
    .replace(LINE_MARK, "")
    .replace(INLINE_MARKS, "");

type MessageEntry = Extract<ThreadFeedEntry, { type: "message" }>;

const entryRunId = (entry: ThreadFeedEntry): RunId | null =>
  entry.type === "message" ? entry.message.runId : entry.runId;

const isOrdinaryWork = ({ toolLike, prominent, projectedItem: { item } }: ThreadFeedActivity) =>
  toolLike && !prominent && item.type !== "approval_request" && item.type !== "user_input_request";

/** What a relay-only run may hide: Home's replies and plain tool work. Anything else stays in Home's feed. */
function hideable(entry: ThreadFeedEntry): boolean {
  if (entry.type === "message") return entry.message.role === "assistant";
  return entry.type === "activity-group" && entry.activities.every(isOrdinaryWork);
}

function isOtherInput(entry: ThreadFeedEntry): boolean {
  if (entry.type === "message") return entry.message.role === "user";
  return (
    entry.type === "activity-group" &&
    entry.activities.some((a) => a.projectedItem.item.type === "notification")
  );
}

/**
 * Runs that a voice relay starts in the loaded feed and only relays feed, keyed to their call.
 * A run whose start is outside the loaded feed stays visible.
 */
function relayRuns(
  feed: ReadonlyArray<ThreadFeedEntry>,
  voiceSender: (entry: ThreadFeedEntry) => ThreadId | undefined,
): ReadonlyMap<RunId, ThreadId> {
  const runs = new Map<RunId, ThreadId | null>();
  for (const entry of feed) {
    const runId = entryRunId(entry);
    if (runId === null) continue;
    const sender = voiceSender(entry);
    if (!runs.has(runId)) runs.set(runId, sender ?? null);
    else if (sender === undefined && isOtherInput(entry)) runs.set(runId, null);
  }
  return new Map([...runs].flatMap(([runId, call]) => (call === null ? [] : [[runId, call]])));
}

interface Call {
  readonly relays: MessageEntry[];
  newestIndex: number;
  preview: VoiceCallCard["preview"] | null;
}

export function groupVoiceRelays(
  feed: ReadonlyArray<ThreadFeedEntry>,
  isVoiceThread: (id: ThreadId) => boolean,
): ReadonlyArray<ThreadFeedEntry> {
  const voiceSender = (entry: ThreadFeedEntry) => {
    const sender = entry.type === "message" ? relaySender(entry.message) : undefined;
    return sender !== undefined && isVoiceThread(sender) ? sender : undefined;
  };
  const runs = relayRuns(feed, voiceSender);
  const calls = new Map<ThreadId, Call>();
  const removed = new Set<number>();
  feed.forEach((entry, index) => {
    const sender = voiceSender(entry);
    const runId = entryRunId(entry);
    const runCall = runId === null || !hideable(entry) ? undefined : runs.get(runId);
    const callId = sender ?? runCall;
    if (callId === undefined) return;
    removed.add(index);
    const call = calls.get(callId) ?? { relays: [], newestIndex: index, preview: null };
    calls.set(callId, call);
    call.newestIndex = index;
    if (entry.type !== "message") return;
    const text = entry.message.text.trim();
    if (sender !== undefined) {
      call.relays.push(entry);
      call.preview = { home: false, text: text.replace(VOICE_PREFIX, "") };
    } else if (text !== "") {
      call.preview = { home: true, text: plainLine(text) };
    }
  });
  if (calls.size === 0) return feed;
  const cardAt = new Map(
    [...calls].map(([voiceThreadId, call]) => [
      call.newestIndex,
      callCard(voiceThreadId, call, feed[call.newestIndex]!.createdAt),
    ]),
  );
  return feed.flatMap((entry, index) => cardAt.get(index) ?? (removed.has(index) ? [] : entry));
}

function callCard(voiceThreadId: ThreadId, call: Call, at: string): ThreadFeedEntry[] {
  const [first] = call.relays;
  if (first === undefined || call.preview === null) return [];
  // A runless prompt: with its run's id, the run's earlier visible rows would fold under the prompt above.
  const message = { ...first.message, runId: null };
  cards.set(message, {
    voiceThreadId,
    requests: call.relays.length,
    relayTimes: call.relays.map((relay) => Date.parse(relay.message.createdAt)),
    at,
    preview: call.preview,
  });
  return [{ ...first, message }];
}
