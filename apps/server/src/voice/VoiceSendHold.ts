/**
 * Fork: while the phone's barge-in gate judges a sound Amar made after his line went out, the
 * voice agent's `t3_home_send` waits here instead of reaching Home.
 */
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** Outlasts the phone's own cap plus a stopped run winding down, so only a lost phone reaches it. */
export const HOLD_BACKSTOP_MS = 15_000;

interface Hold {
  readonly since: number;
  readonly released: Deferred.Deferred<void>;
}

export class VoiceSendHold extends Context.Service<
  VoiceSendHold,
  {
    readonly set: (callId: string, held: boolean) => Effect.Effect<void>;
    /** Waits until the call's sends are released; true when it had to wait. */
    readonly wait: (callId: string) => Effect.Effect<boolean>;
  }
>()("t3/voice/VoiceSendHold") {}

export const make = Effect.sync(() => {
  const holds = new Map<string, Hold>();

  const live = (callId: string, now: number) => {
    const hold = holds.get(callId);
    return hold !== undefined && now - hold.since < HOLD_BACKSTOP_MS ? hold : undefined;
  };

  const release = Effect.fn("VoiceSendHold.release")(function* (callId: string) {
    const hold = holds.get(callId);
    if (hold === undefined) return;
    holds.delete(callId);
    yield* Deferred.succeed(hold.released, undefined);
  });

  const set = Effect.fn("VoiceSendHold.set")(function* (callId: string, held: boolean) {
    if (!held) return yield* release(callId);
    const now = yield* Clock.currentTimeMillis;
    if (live(callId, now) !== undefined) return;
    yield* release(callId);
    holds.set(callId, { since: now, released: yield* Deferred.make<void>() });
  });

  const wait = Effect.fn("VoiceSendHold.wait")(function* (callId: string) {
    const now = yield* Clock.currentTimeMillis;
    const hold = live(callId, now);
    if (hold === undefined) return false;
    yield* Deferred.await(hold.released).pipe(
      Effect.timeoutOption(hold.since + HOLD_BACKSTOP_MS - now),
    );
    return true;
  });

  return VoiceSendHold.of({ set, wait });
});

export const layer = Layer.effect(VoiceSendHold, make);
