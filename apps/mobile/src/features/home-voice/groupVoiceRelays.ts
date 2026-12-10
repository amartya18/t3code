import type { RunId, ThreadId } from "@t3tools/contracts";

import type {
  ThreadFeedEntry,
  ThreadFeedMessage,
} from "@t3tools/client-runtime/work-log/thread-feed";

export const VOICE_THREAD_TAG = "voice";

export interface VoiceCallCard {
  readonly voiceThreadId: ThreadId;
  readonly requests: number;
  readonly minutes: number;
  readonly lastRequest: string;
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

export function callMinutes(times: ReadonlyArray<number>): number {
  return Math.max(1, Math.ceil((Math.max(...times) - Math.min(...times)) / 60_000));
}

const VOICE_PREFIX = /^[^:\n]{1,40} \(voice\):\s*/;

type MessageEntry = Extract<ThreadFeedEntry, { type: "message" }>;

interface Relay {
  readonly entry: MessageEntry;
  readonly sender: ThreadId;
}

const entryRunId = (entry: ThreadFeedEntry): RunId | null =>
  entry.type === "message" ? entry.message.runId : entry.runId;

function inputOf(entry: ThreadFeedEntry, isVoiceThread: (id: ThreadId) => boolean) {
  if (entry.type === "activity-group") {
    const report = entry.activities.some((a) => a.projectedItem.item.type === "notification");
    return report ? "other" : null;
  }
  if (entry.type !== "message" || entry.message.role !== "user") return null;
  const sender = relaySender(entry.message);
  return sender !== undefined && isVoiceThread(sender) ? "relay" : "other";
}

/** Runs whose every input is a voice relay: Home's answers there live on the call's page. */
function relayRuns(
  feed: ReadonlyArray<ThreadFeedEntry>,
  isVoiceThread: (id: ThreadId) => boolean,
): ReadonlySet<RunId | null> {
  const onlyRelays = new Map<RunId, boolean>();
  for (const entry of feed) {
    const input = inputOf(entry, isVoiceThread);
    const runId = entryRunId(entry);
    if (input === null || runId === null) continue;
    onlyRelays.set(runId, (onlyRelays.get(runId) ?? true) && input === "relay");
  }
  return new Set([...onlyRelays].flatMap(([runId, only]) => (only ? [runId] : [])));
}

export function groupVoiceRelays(
  feed: ReadonlyArray<ThreadFeedEntry>,
  isVoiceThread: (id: ThreadId) => boolean,
): ReadonlyArray<ThreadFeedEntry> {
  const relays = feed.flatMap((entry): Relay | [] => {
    if (entry.type !== "message") return [];
    const sender = relaySender(entry.message);
    return sender !== undefined && isVoiceThread(sender) ? { entry, sender } : [];
  });
  if (relays.length === 0) return feed;
  const hidden = relayRuns(feed, isVoiceThread);
  const senders = new Map(relays.map((relay) => [relay.entry.id, relay.sender]));
  const folded = new Set<ThreadId>();
  return feed.flatMap((entry) => {
    const sender = senders.get(entry.id);
    if (sender === undefined) return hidden.has(entryRunId(entry)) ? [] : entry;
    if (folded.has(sender)) return [];
    folded.add(sender);
    return callCard(
      sender,
      relays.flatMap((relay) => (relay.sender === sender ? relay.entry : [])),
    );
  });
}

function callCard(voiceThreadId: ThreadId, call: ReadonlyArray<MessageEntry>) {
  const minutes = callMinutes(call.map(({ message }) => Date.parse(message.createdAt)));
  const lastRequest = call.at(-1)?.message.text.replace(VOICE_PREFIX, "").trim() ?? "";
  return call.slice(0, 1).map((first) => {
    const message = { ...first.message, runId: null };
    cards.set(message, { voiceThreadId, requests: call.length, minutes, lastRequest });
    return { ...first, message };
  });
}
