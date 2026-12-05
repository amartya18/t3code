import { requireOptionalNativeModule, type EventSubscription } from "expo";

const EVENT = "T3VoipCallEvent";

export interface VoipCall {
  readonly callId: string;
  readonly callerName: string;
  readonly callerThreadId: string;
  /** Unix ms. The phone stops ringing then on its own, even if JS never loaded. */
  readonly expiresAt: number;
}

/** How a call ended on this phone. Ends JS asks for itself (`endCall`) send no event. */
export type VoipCallEndReason = "completed" | "declined" | "missed" | "filtered" | "failed";

/** CallKit's reasons for a call that ended somewhere other than this phone. */
export type VoipCallRemoteEndReason =
  | "remoteEnded"
  | "unanswered"
  | "answeredElsewhere"
  | "failed"
  | "declinedElsewhere";

/** Events wait natively, in order, until the first listener or `pendingEvents()` takes them. */
export type VoipCallEvent =
  | (VoipCall & { readonly type: "incoming" })
  | (VoipCall & { readonly type: "ended"; readonly reason: VoipCallEndReason })
  | { readonly type: "voipToken"; readonly token: string }
  | { readonly type: "voipTokenInvalidated" }
  | {
      readonly type: "startCallFromRecents";
      /** The thread of an agent call tapped in Phone's Recents; no CallKit call is started for it. */
      readonly threadId: string;
    };

export interface VoipCalls {
  addListener(listener: (event: VoipCallEvent) => void): EventSubscription;
  /** Takes the events still waiting for a listener. */
  pendingEvents(): Promise<ReadonlyArray<VoipCallEvent>>;
  /** Hex. */
  currentVoipToken(): Promise<string | null>;
  endCall(callId: string, reason: VoipCallRemoteEndReason): Promise<void>;
  /** Runs a VoIP push's JSON through the PushKit path, for simulators that get no VoIP pushes. Dev builds only. */
  simulateIncoming?(payload: Readonly<Record<string, unknown>>): Promise<void>;
}

interface NativeVoipCall extends Omit<VoipCalls, "addListener" | "simulateIncoming"> {
  addListener(event: typeof EVENT, listener: (event: VoipCallEvent) => void): EventSubscription;
  simulateIncoming(payload: Readonly<Record<string, unknown>>): Promise<void>;
}

const native = requireOptionalNativeModule<NativeVoipCall>("T3VoipCall");

/** Null on builds without the native module, and on Android. */
export const voipCalls: VoipCalls | null = native && {
  addListener: (listener) => native.addListener(EVENT, listener),
  pendingEvents: () => native.pendingEvents(),
  currentVoipToken: () => native.currentVoipToken(),
  endCall: (callId, reason) => native.endCall(callId, reason),
  ...(__DEV__ && {
    simulateIncoming: (payload: Readonly<Record<string, unknown>>) =>
      native.simulateIncoming(payload),
  }),
};
