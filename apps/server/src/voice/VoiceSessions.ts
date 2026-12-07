import { isHomeThreadId, type ThreadId, VoiceGateError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

/** A voice session outlives its phone's gate this long, so a reconnect or a restart keeps it. */
export const VOICE_SESSION_GRACE_MS = 60_000;

/** Home's thread can change during a call, so it is found at each relay. */
export type VoicePeer = "home" | ThreadId;

export class VoiceSessions extends Context.Reference<{
  /**
   * Held while the phone's voice gate is open on the voice thread, and for the grace after.
   * The first gate fixes the peer for the session's life; a gate naming another is refused.
   */
  readonly hold: (
    voiceThreadId: string,
    peer: ThreadId | undefined,
  ) => Effect.Effect<void, VoiceGateError, Scope.Scope>;
  readonly peerOf: (voiceThreadId: string) => VoicePeer | undefined;
}>("t3/voice/VoiceSessions", {
  defaultValue: () => {
    const sessions = new Map<string, { readonly peer: VoicePeer; holds: number }>();
    const release = (voiceThreadId: string) => {
      const session = sessions.get(voiceThreadId);
      if (session === undefined) return;
      session.holds -= 1;
      if (session.holds === 0) sessions.delete(voiceThreadId);
    };
    return {
      hold: (voiceThreadId, named) =>
        Effect.acquireRelease(
          Effect.suspend(() => {
            const peer = named === undefined || isHomeThreadId(named) ? "home" : named;
            const session = sessions.get(voiceThreadId) ?? { peer, holds: 0 };
            if (session.peer !== peer) {
              return Effect.fail(
                new VoiceGateError({
                  message: "This voice call already relays to another thread.",
                }),
              );
            }
            session.holds += 1;
            sessions.set(voiceThreadId, session);
            return Effect.void;
          }),
          () =>
            Effect.sync(() => release(voiceThreadId)).pipe(
              Effect.delay(VOICE_SESSION_GRACE_MS),
              Effect.forkDetach,
            ),
        ),
      peerOf: (voiceThreadId) => sessions.get(voiceThreadId)?.peer,
    };
  },
}) {}
