import {
  isHomeThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2StoredEvent,
  type ThreadId,
  VoiceGateError,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

const VOICE_THREAD_TAG = "voice";
/** A voice session outlives its phone's gate this long, so a reconnect or a restart keeps it. */
export const VOICE_SESSION_GRACE_MS = 60_000;

export type VoicePeer =
  | { readonly kind: "home" }
  | { readonly kind: "thread"; readonly threadId: ThreadId };

const peerKey = (peer: VoicePeer) => (peer.kind === "home" ? "home" : peer.threadId);

interface Session {
  readonly peer: VoicePeer;
  readonly holds: number;
}

export class VoiceThreads extends Context.Reference<{
  readonly has: (threadId: string) => boolean;
  /** The gate's session covers a new voice thread until its tag lands. */
  readonly isVoiceThread: (thread: Pick<OrchestrationV2AppThread, "id" | "tags">) => boolean;
  /** A run's thread can predate the tag landing, so it only ever adds. */
  readonly noteRunThread: (thread: Pick<OrchestrationV2AppThread, "id" | "tags">) => void;
  readonly noteStoredEvents: (events: ReadonlyArray<OrchestrationV2StoredEvent>) => void;
  /**
   * Held while the phone's voice gate is open on the voice thread, and for the grace after.
   * The first gate fixes the peer for the session's life; a gate naming another is refused.
   */
  readonly session: (
    voiceThreadId: string,
    peer: ThreadId | undefined,
  ) => Effect.Effect<void, VoiceGateError, Scope.Scope>;
  /** Whom the voice thread relays to, only while its session is live. */
  readonly peerOf: (voiceThreadId: string) => VoicePeer | undefined;
}>("t3/orchestration-v2/VoiceThreads", {
  defaultValue: () => {
    const threadIds = new Set<string>();
    const sessions = new Map<string, Session>();
    return {
      has: (threadId) => threadIds.has(threadId),
      isVoiceThread: (thread) =>
        thread.tags?.includes(VOICE_THREAD_TAG) === true || sessions.has(thread.id),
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
      session: (voiceThreadId, peer) =>
        Effect.acquireRelease(
          Effect.suspend(() => {
            const wanted: VoicePeer =
              peer === undefined || isHomeThreadId(peer)
                ? { kind: "home" }
                : { kind: "thread", threadId: peer };
            const current = sessions.get(voiceThreadId);
            if (current !== undefined && peerKey(current.peer) !== peerKey(wanted)) {
              return Effect.fail(
                new VoiceGateError({
                  reason: "failed",
                  message: "This voice call already relays to another thread.",
                }),
              );
            }
            sessions.set(voiceThreadId, { peer: wanted, holds: (current?.holds ?? 0) + 1 });
            return Effect.void;
          }),
          () =>
            Effect.sync(() => {
              const session = sessions.get(voiceThreadId);
              if (session !== undefined && session.holds > 1)
                sessions.set(voiceThreadId, { ...session, holds: session.holds - 1 });
              else sessions.delete(voiceThreadId);
            }).pipe(Effect.delay(VOICE_SESSION_GRACE_MS), Effect.forkDetach),
        ).pipe(Effect.asVoid),
      peerOf: (voiceThreadId) => sessions.get(voiceThreadId)?.peer,
    };
  },
}) {}
