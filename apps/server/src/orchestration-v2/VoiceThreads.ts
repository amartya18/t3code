import {
  isHomeThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2StoredEvent,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";

const VOICE_THREAD_TAG = "voice";

export type VoicePeer =
  | { readonly kind: "home" }
  | { readonly kind: "thread"; readonly threadId: ThreadId };

export class VoiceThreads extends Context.Reference<{
  readonly has: (threadId: string) => boolean;
  /** A run's thread can predate the tag landing, so it only ever adds. */
  readonly noteRunThread: (thread: Pick<OrchestrationV2AppThread, "id" | "tags">) => void;
  readonly noteStoredEvents: (events: ReadonlyArray<OrchestrationV2StoredEvent>) => void;
  readonly notePeer: (voiceThreadId: string, peer: ThreadId | undefined) => void;
  readonly peerOf: (voiceThreadId: string) => VoicePeer | undefined;
}>("t3/orchestration-v2/VoiceThreads", {
  defaultValue: () => {
    const threadIds = new Set<string>();
    const peers = new Map<string, VoicePeer>();
    return {
      has: (threadId) => threadIds.has(threadId),
      noteRunThread: (thread) => {
        if (thread.tags?.includes(VOICE_THREAD_TAG)) threadIds.add(thread.id);
      },
      noteStoredEvents: (events) => {
        for (const { event } of events) {
          if (event.type !== "thread.tags-updated") continue;
          if (event.payload.tags?.includes(VOICE_THREAD_TAG)) threadIds.add(event.threadId);
          else threadIds.delete(event.threadId);
        }
      },
      notePeer: (voiceThreadId, peer) => {
        peers.set(
          voiceThreadId,
          peer === undefined || isHomeThreadId(peer)
            ? { kind: "home" }
            : { kind: "thread", threadId: peer },
        );
      },
      peerOf: (voiceThreadId) => peers.get(voiceThreadId),
    };
  },
}) {}
