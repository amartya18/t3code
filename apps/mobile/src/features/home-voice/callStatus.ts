import type { CallPhase } from "./callPhase";

export type CallStatus = Exclude<CallPhase, "starting"> | "muted" | "reconnecting";

export function callStatus(
  phase: CallPhase | null,
  muted: boolean,
  offline: boolean,
): CallStatus | null {
  if (offline) return "reconnecting";
  switch (phase) {
    case "starting":
      return null;
    case "speaking":
    case "ducked":
    case "ending":
      return phase;
    case "listening":
    case "hearing":
    case "thinking":
    case null:
      return muted ? "muted" : phase;
  }
}
