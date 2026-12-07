import type { ThreadId } from "@t3tools/contracts";

import type {
  ThreadFeedEntry,
  ThreadFeedMessage,
} from "@t3tools/client-runtime/work-log/thread-feed";

export const VOICE_THREAD_TAG = "voice";

export interface VoiceRelayCard {
  readonly requests: number;
  readonly minutes: number;
}

const cards = new WeakMap<ThreadFeedMessage, VoiceRelayCard>();

export function voiceRelayCard(message: ThreadFeedMessage): VoiceRelayCard | undefined {
  return cards.get(message);
}

const VOICE_PREFIX = /^[^:\n]{1,40} \(voice\):\s*/;

interface Relay {
  readonly entry: Extract<ThreadFeedEntry, { type: "message" }>;
  readonly sender: ThreadId;
}

function relayOf(entry: ThreadFeedEntry, isVoiceThread: (id: ThreadId) => boolean): Relay | [] {
  if (entry.type !== "message") return [];
  const { role, createdBy, linkedSender, senderThreadId: sender } = entry.message;
  const fromAgent = role === "user" && createdBy === "agent" && linkedSender === undefined;
  return fromAgent && sender !== undefined && isVoiceThread(sender) ? { entry, sender } : [];
}

export function groupVoiceRelays(
  feed: ReadonlyArray<ThreadFeedEntry>,
  isVoiceThread: (id: ThreadId) => boolean,
): ReadonlyArray<ThreadFeedEntry> {
  const relays = feed.flatMap((entry) => relayOf(entry, isVoiceThread));
  if (relays.length === 0) return feed;
  const senders = new Map(relays.map((relay) => [relay.entry.id, relay.sender]));
  const folded = new Set<ThreadId>();
  return feed.flatMap((entry) => {
    const sender = senders.get(entry.id);
    if (sender === undefined) return entry;
    if (folded.has(sender)) return [];
    folded.add(sender);
    return foldCall(relays.flatMap((relay) => (relay.sender === sender ? relay.entry : [])));
  });
}

function foldCall(call: ReadonlyArray<Relay["entry"]>): ReadonlyArray<ThreadFeedEntry> {
  const times = call.map(({ message }) => Date.parse(message.createdAt));
  const minutes = Math.max(1, Math.ceil((Math.max(...times) - Math.min(...times)) / 60_000));
  const text = call.map(({ message }) => message.text.replace(VOICE_PREFIX, "").trim());
  return call.slice(0, 1).map((first) => {
    const message = { ...first.message, text: text.join("\n\n") };
    cards.set(message, { requests: call.length, minutes });
    return { ...first, message };
  });
}
