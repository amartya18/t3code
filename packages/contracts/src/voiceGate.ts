import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

/** The call's gate and its held sends live exactly as long as this subscription. */
export const VoiceGateOpenInput = Schema.Struct({
  callId: TrimmedNonEmptyString,
  /** The thread the voice agent relays to on this server; an older phone names none, meaning Home. */
  peer: Schema.optionalKey(ThreadId),
  /** The Claude instance the gate runs on; an older phone names none, meaning `claudeAgent`. */
  instanceId: Schema.optionalKey(ProviderInstanceId),
});
export type VoiceGateOpenInput = typeof VoiceGateOpenInput.Type;

export const VoiceGateStatus = Schema.Struct({ ready: Schema.Boolean });
export type VoiceGateStatus = typeof VoiceGateStatus.Type;

/** Do words heard over the voice agent take the turn ("stop") or let it keep talking ("go")? */
export const VoiceGateAskInput = Schema.Struct({
  callId: TrimmedNonEmptyString,
  heard: Schema.String,
  agentSaid: Schema.String,
  /** The line the agent is saying ends the call once it has played. */
  endsCall: Schema.optionalKey(Schema.Boolean),
  /** The words' mic peak as a share of his usual peak, so 1 is usual. */
  loudness: Schema.optionalKey(Schema.Number),
});
export type VoiceGateAskInput = typeof VoiceGateAskInput.Type;

export const VoiceGateAnswer = Schema.Struct({ verdict: Schema.Literals(["stop", "go"]) });
export type VoiceGateAnswer = typeof VoiceGateAnswer.Type;

/** While held, the voice agent's relays wait for the gate's verdict. */
export const VoiceGateHoldInput = Schema.Struct({
  callId: TrimmedNonEmptyString,
  held: Schema.Boolean,
});
export type VoiceGateHoldInput = typeof VoiceGateHoldInput.Type;

export class VoiceGateError extends Schema.TaggedError<VoiceGateError>()("VoiceGateError", {
  message: Schema.String,
}) {}

export const LiveVoiceInput = Schema.Struct({
  version: Schema.Literal(1),
  main: ThreadId,
  offer: Schema.String.check(Schema.isMaxLength(32_768)),
  questions: Schema.Array(Schema.String.check(Schema.isMaxLength(600))).check(
    Schema.isMaxLength(12),
  ),
});
export type LiveVoiceInput = typeof LiveVoiceInput.Type;

export const LiveVoiceEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("answer"), sdp: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("transcript"),
    role: Schema.Literals(["user", "assistant"]),
    text: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("heartbeat") }),
  Schema.Struct({ type: Schema.Literal("repeat") }),
  Schema.Struct({
    type: Schema.Literal("ended"),
    reason: Schema.Literals(["busy", "changed", "setup", "allowance", "disconnected"]),
  }),
]);
export type LiveVoiceEvent = typeof LiveVoiceEvent.Type;
