import { requireOptionalNativeModule, type EventSubscription } from "expo";

const EVENT = "T3VoipCallEvent";

export interface VoipCall {
  readonly callId: string;
  readonly callerName: string;
  readonly callerThreadId: string;
  readonly environmentId: string;
  /** Unix ms. The phone stops ringing then on its own, even if JS never loaded. */
  readonly expiresAt: number;
}

/**
 * How a call ended on this phone: `declined` before `reportConnected`, `completed` after.
 * Ends JS asks for with `endCall` or `failAnswer` send no event; `hangUp` does.
 */
export type VoipCallEndReason = "completed" | "declined" | "missed" | "filtered" | "failed";

export type VoipCallRemoteEndReason =
  | "remoteEnded"
  | "unanswered"
  | "answeredElsewhere"
  | "failed"
  | "declinedElsewhere";

/** Events wait natively, in order, until the first listener or `pendingEvents()` takes them. */
export type VoipCallEvent =
  | (VoipCall & { readonly type: "incoming" })
  /** The user answered. The answer is held until `fulfillAnswer` or `failAnswer`, or fails natively. */
  | (VoipCall & { readonly type: "answerRequested" })
  | (VoipCall & { readonly type: "muted"; readonly muted: boolean })
  | (VoipCall & { readonly type: "ended"; readonly reason: VoipCallEndReason })
  /** CallKit activated the audio session; only now may VoiceEngine start on it. */
  | { readonly type: "audioActivated" }
  | { readonly type: "audioDeactivated" }
  | { readonly type: "voipToken"; readonly token: string }
  | { readonly type: "voipTokenInvalidated" }
  | { readonly type: "startHomeVoiceCall" }
  | {
      readonly type: "startCallFromRecents";
      readonly threadId: string;
    };

export interface VoipCalls {
  addListener(listener: (event: VoipCallEvent) => void): EventSubscription;
  pendingEvents(): Promise<ReadonlyArray<VoipCallEvent>>;
  currentVoipToken(): Promise<string | null>;
  /**
   * Lets the held answer go through; CallKit then activates the audio session unless it already is
   * active. False when the call no longer waits on an answer. If `audioActivated` never comes, the
   * call ends `failed`.
   */
  fulfillAnswer(callId: string): Promise<boolean>;
  failAnswer(callId: string): Promise<void>;
  reportConnected(callId: string): Promise<void>;
  endCall(callId: string, reason: VoipCallRemoteEndReason): Promise<void>;
  hangUp(callId: string): Promise<void>;
  setMuted(callId: string, muted: boolean): Promise<void>;
}

interface NativeVoipCall extends Omit<VoipCalls, "addListener"> {
  addListener(event: typeof EVENT, listener: (event: VoipCallEvent) => void): EventSubscription;
}

const native = requireOptionalNativeModule<NativeVoipCall>("T3VoipCall");

/** Null on builds without the native module, and on Android. */
export const voipCalls: VoipCalls | null = native && {
  addListener: (listener) => native.addListener(EVENT, listener),
  pendingEvents: () => native.pendingEvents(),
  currentVoipToken: () => native.currentVoipToken(),
  fulfillAnswer: (callId) => native.fulfillAnswer(callId),
  failAnswer: (callId) => native.failAnswer(callId),
  reportConnected: (callId) => native.reportConnected(callId),
  endCall: (callId, reason) => native.endCall(callId, reason),
  hangUp: (callId) => native.hangUp(callId),
  setMuted: (callId, muted) => native.setMuted(callId, muted),
};
