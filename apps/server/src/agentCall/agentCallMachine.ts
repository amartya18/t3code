import type {
  AgentCall,
  AgentCallDeviceEndReason,
  AgentCallEndReason,
  AgentCallRing,
  ThreadId,
} from "@t3tools/contracts";

/** How long the phone rings before CallKit gives up. */
export const RING_WINDOW_MS = 30_000;
/** The phone reports a missed call itself; the server ends one only when it never does. */
export const RING_BACKSTOP_GRACE_MS = 15_000;
export const CONNECTING_TIMEOUT_MS = 45_000;

export type AgentCallEvent =
  | { readonly type: "answer"; readonly deviceId: string; readonly at: string }
  | {
      readonly type: "connected";
      readonly deviceId: string;
      readonly at: string;
      readonly voiceThreadId?: ThreadId | undefined;
    }
  | {
      readonly type: "end";
      readonly reason: AgentCallEndReason;
      readonly deviceId: string;
      readonly at: string;
    }
  | { readonly type: "unreached"; readonly deviceIds: ReadonlyArray<string>; readonly at: string }
  | { readonly type: "ringTimeout"; readonly at: string }
  | { readonly type: "connectTimeout"; readonly at: string }
  | { readonly type: "abandoned"; readonly at: string };

const ENDS_EVERY_RING: ReadonlySet<AgentCallEndReason> = new Set(["declined", "cancelled"]);
const RING_ENDS_MOST_TELLING_FIRST: ReadonlyArray<AgentCallDeviceEndReason> = [
  "busy",
  "missed",
  "filtered",
  "failed",
];
const ANSWERED_END_REASONS: ReadonlySet<AgentCallEndReason> = new Set(["completed", "failed"]);

const ended = <C extends AgentCall>(call: C, reason: AgentCallEndReason, at: string): C => ({
  ...call,
  state: "ended",
  endReason: reason,
  endedAt: at,
});

const mostTelling = (rings: ReadonlyArray<AgentCallRing>): AgentCallEndReason =>
  RING_ENDS_MOST_TELLING_FIRST.find((reason) =>
    rings.some((ring) => (ring.endReason ?? "missed") === reason),
  ) ?? "missed";

function endRings<C extends AgentCall>(
  call: C,
  deviceIds: ReadonlyArray<string>,
  reason: AgentCallDeviceEndReason,
  at: string,
): C {
  if (call.rings === undefined) return ended(call, reason, at);
  const endsHere = (ring: AgentCallRing) =>
    ring.endReason === undefined && deviceIds.includes(ring.deviceId);
  if (!call.rings.some(endsHere)) return call;
  const rings = call.rings.map((ring) => (endsHere(ring) ? { ...ring, endReason: reason } : ring));
  return rings.some((ring) => ring.endReason === undefined)
    ? { ...call, rings }
    : ended({ ...call, rings }, mostTelling(rings), at);
}

/**
 * The one place a call changes state. It returns `call` itself when the event changes nothing,
 * so a repeated event is a no-op and `ended` absorbs everything after it.
 */
export function transition<C extends AgentCall>(call: C, event: AgentCallEvent): C {
  if (call.state === "ended") return call;
  switch (event.type) {
    case "answer":
      return call.state === "ringing"
        ? {
            ...call,
            state: "connecting",
            answeredByDeviceId: event.deviceId,
            answeredAt: event.at,
          }
        : call;
    case "connected":
      return call.state === "connecting" && call.answeredByDeviceId === event.deviceId
        ? {
            ...call,
            state: "connected",
            ...(event.voiceThreadId === undefined ? {} : { voiceThreadId: event.voiceThreadId }),
          }
        : call;
    case "end": {
      if (call.state === "ringing") {
        if (ENDS_EVERY_RING.has(event.reason)) return ended(call, event.reason, event.at);
        const reason = RING_ENDS_MOST_TELLING_FIRST.find((candidate) => candidate === event.reason);
        return reason === undefined ? call : endRings(call, [event.deviceId], reason, event.at);
      }
      return event.deviceId === call.answeredByDeviceId && ANSWERED_END_REASONS.has(event.reason)
        ? ended(call, event.reason, event.at)
        : call;
    }
    case "unreached":
      return call.state === "ringing" ? endRings(call, event.deviceIds, "failed", event.at) : call;
    case "ringTimeout":
      return call.state === "ringing" ? ended(call, mostTelling(call.rings ?? []), event.at) : call;
    case "connectTimeout":
      return call.state === "connecting" ? ended(call, "failed", event.at) : call;
    case "abandoned":
      return call.state === "connected" ? ended(call, "completed", event.at) : call;
  }
}

export const isAnsweredBy = (call: AgentCall, deviceId: string): boolean =>
  (call.state === "connecting" || call.state === "connected") &&
  call.answeredByDeviceId === deviceId;
