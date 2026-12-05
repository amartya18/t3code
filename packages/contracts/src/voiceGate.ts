/**
 * The voice call's barge-in gate: a warm small model that tells whether words heard over the
 * voice agent take the turn ("stop") or let it keep talking ("go").
 */
import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** The models the gate may run; decoding is the allow-list the server passes to the CLI. */
export const VoiceGateModel = Schema.Literals([
  "claude-sonnet-5-5",
  "claude-haiku-4-5",
  "claude-haiku-5-5",
]);
export type VoiceGateModel = typeof VoiceGateModel.Type;
export const DEFAULT_VOICE_GATE_MODEL: VoiceGateModel = "claude-sonnet-5-5";

/** One gate session per call; it lives exactly as long as this subscription. */
export const VoiceGateOpenInput = Schema.Struct({
  callId: TrimmedNonEmptyString,
  model: Schema.optionalKey(VoiceGateModel),
  /** The thread the voice agent relays to on this server; an older phone names none, meaning Home. */
  peer: Schema.optionalKey(ThreadId),
});
export type VoiceGateOpenInput = typeof VoiceGateOpenInput.Type;

export const VoiceGateStatus = Schema.Struct({
  ready: Schema.Boolean,
});
export type VoiceGateStatus = typeof VoiceGateStatus.Type;

/** The mic's RMS while it heard the words. */
export const VoiceGateMicLevel = Schema.Struct({
  median: Schema.Number,
  peak: Schema.Number,
});
export type VoiceGateMicLevel = typeof VoiceGateMicLevel.Type;

export const VoiceGateAskInput = Schema.Struct({
  callId: TrimmedNonEmptyString,
  heard: Schema.String,
  agentSaid: Schema.String,
  micLevel: Schema.NullOr(VoiceGateMicLevel),
  /** The typical peak of his own turns this call, null until he has spoken. */
  speakingPeak: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  /** The line the agent is saying ends the call once it has played. */
  endsCall: Schema.optionalKey(Schema.Boolean),
});
export type VoiceGateAskInput = typeof VoiceGateAskInput.Type;

/** While held, the voice agent's sends to Home wait for the gate's verdict. */
export const VoiceGateHoldInput = Schema.Struct({
  callId: TrimmedNonEmptyString,
  held: Schema.Boolean,
});
export type VoiceGateHoldInput = typeof VoiceGateHoldInput.Type;

export const VoiceGateAnswer = Schema.Struct({
  verdict: Schema.Literals(["stop", "go"]),
  /** From the question reaching the model to its answer. */
  modelMs: Schema.Number,
});
export type VoiceGateAnswer = typeof VoiceGateAnswer.Type;

export class VoiceGateError extends Schema.TaggedError<VoiceGateError>()("VoiceGateError", {
  reason: Schema.Literals(["notReady", "failed", "unclear"]),
  message: Schema.String,
}) {}
