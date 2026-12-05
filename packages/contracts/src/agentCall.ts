import * as Schema from "effect/Schema";

import { EnvironmentId, IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { PushDeviceId } from "./pushNotifications.ts";

/** Also the CallKit call UUID and the VoIP push's `apns-id`. */
export const AgentCallId = Schema.String.check(Schema.isUUID()).pipe(Schema.brand("AgentCallId"));
export type AgentCallId = typeof AgentCallId.Type;

export const AgentCallState = Schema.Literals(["ringing", "connecting", "connected", "ended"]);
export type AgentCallState = typeof AgentCallState.Type;

export const AgentCallEndReason = Schema.Literals([
  "completed",
  "declined",
  "missed",
  "filtered",
  "busy",
  "cancelled",
  "failed",
]);
export type AgentCallEndReason = typeof AgentCallEndReason.Type;

const AGENT_CALL_REASON_MAX_LENGTH = 200;
const AGENT_CALL_OPENER_MAX_LENGTH = 500;

export const AgentCall = Schema.Struct({
  id: AgentCallId,
  callerThreadId: ThreadId,
  /** Stamped by the server from the calling thread, never by the agent. */
  callerName: TrimmedNonEmptyString,
  reason: TrimmedNonEmptyString,
  opener: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
  /** The end of the ring window. */
  expiresAt: IsoDateTime,
  state: AgentCallState,
  endReason: Schema.optional(AgentCallEndReason),
  endedAt: Schema.optional(IsoDateTime),
  answeredByDeviceId: Schema.optional(PushDeviceId),
  answeredAt: Schema.optional(IsoDateTime),
  clientRequestId: Schema.optional(TrimmedNonEmptyString),
  voiceThreadId: Schema.optional(ThreadId),
});
export type AgentCall = typeof AgentCall.Type;

/** The whole VoIP push payload. */
export const AgentCallPush = Schema.Struct({
  callId: AgentCallId,
  callerName: TrimmedNonEmptyString,
  callerThreadId: ThreadId,
  /** The server the phone answers on, when it is paired with several. */
  environmentId: EnvironmentId,
  expiresAt: IsoDateTime,
});
export type AgentCallPush = typeof AgentCallPush.Type;

export const AgentCallAnswerInput = Schema.Struct({
  callId: AgentCallId,
  deviceId: PushDeviceId,
});
export type AgentCallAnswerInput = typeof AgentCallAnswerInput.Type;

export const AgentCallAnswerResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("ok"),
    callerThreadId: ThreadId,
    callerName: TrimmedNonEmptyString,
    reason: TrimmedNonEmptyString,
    opener: TrimmedNonEmptyString,
  }),
  /** Answered on another device, ended, or never placed here. */
  Schema.Struct({
    kind: Schema.Literal("gone"),
    state: AgentCallState,
    endReason: Schema.optional(AgentCallEndReason),
  }),
]);
export type AgentCallAnswerResult = typeof AgentCallAnswerResult.Type;

/** The reasons a phone may end a call with; `cancelled` belongs to the server. */
export const AgentCallDeviceEndReason = Schema.Literals([
  "completed",
  "declined",
  "missed",
  "filtered",
  "busy",
  "failed",
]);
export type AgentCallDeviceEndReason = typeof AgentCallDeviceEndReason.Type;

const AgentCallReportTarget = {
  callId: AgentCallId,
  deviceId: PushDeviceId,
};

export const AgentCallReportInput = Schema.Union([
  Schema.Struct({
    ...AgentCallReportTarget,
    event: Schema.Literal("connected"),
    /** The voice session's thread, which the caller's outcome points to. */
    voiceThreadId: Schema.optional(ThreadId),
  }),
  Schema.Struct({
    ...AgentCallReportTarget,
    event: Schema.Literal("ended"),
    endReason: AgentCallDeviceEndReason,
  }),
]);
export type AgentCallReportInput = typeof AgentCallReportInput.Type;

export const AgentCallWatchInput = Schema.Struct({ callId: AgentCallId });
export type AgentCallWatchInput = typeof AgentCallWatchInput.Type;

/** What a ringing phone needs to end its CallKit call: cancelled, answered elsewhere, or missed. */
export const AgentCallStatus = Schema.Struct({
  state: AgentCallState,
  endReason: Schema.optional(AgentCallEndReason),
  answeredByDeviceId: Schema.optional(PushDeviceId),
});
export type AgentCallStatus = typeof AgentCallStatus.Type;

export const CallUserInput = Schema.Struct({
  reason: TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_CALL_REASON_MAX_LENGTH)).annotate({
    description:
      "Why you are calling, one short sentence. Briefs the voice agent, and shows on the user's phone if they miss the call.",
  }),
  opener: TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_CALL_OPENER_MAX_LENGTH)).annotate({
    description: "The first thing the user hears when they answer, spoken aloud. Plain speech.",
  }),
  clientRequestId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
});
export type CallUserInput = typeof CallUserInput.Type;

export const CallUserResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ringing"), callId: AgentCallId }),
  Schema.Struct({
    status: Schema.Literals(["busy", "not_allowed", "failed"]),
    message: Schema.String,
  }),
]);
export type CallUserResult = typeof CallUserResult.Type;
