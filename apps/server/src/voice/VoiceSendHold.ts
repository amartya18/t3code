import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

/** Outlasts the phone's own cap plus a stopped run winding down, so only a lost phone reaches it. */
const HOLD_LIMIT = "15 seconds";

export class VoiceSendHold extends Context.Service<
  VoiceSendHold,
  {
    readonly set: (callId: string, held: boolean) => Effect.Effect<void>;
    /** Waits out the call's hold. False when there was none. */
    readonly wait: (callId: string) => Effect.Effect<boolean>;
  }
>()("t3/voice/VoiceSendHold") {}

const make = Effect.gen(function* () {
  // A hold is its own timer: releasing it interrupts the sleep.
  const holds = yield* FiberMap.make<string>();

  return VoiceSendHold.of({
    set: Effect.fn("VoiceSendHold.set")(function* (callId, held) {
      if (held)
        yield* FiberMap.run(holds, callId, Effect.sleep(HOLD_LIMIT), { onlyIfMissing: true });
      else yield* FiberMap.remove(holds, callId);
    }),
    wait: Effect.fn("VoiceSendHold.wait")(function* (callId) {
      const hold = yield* FiberMap.get(holds, callId);
      if (Option.isNone(hold)) return false;
      yield* Fiber.await(hold.value);
      return true;
    }),
  });
});

export const layer = Layer.effect(VoiceSendHold, make);
