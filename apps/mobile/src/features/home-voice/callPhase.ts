import { isTurnOpen } from "./endOfTurn";
import { isSpeaking } from "./speechQueue";
import type { VoiceSpeechState } from "./voiceSpeech";

/**
 * Who has the call's floor, for the screen, the sounds and the haptics to show. `ducked` is the
 * agent still speaking, quieter, while Amar talks over it and the call decides whether to stop.
 */
export type CallPhase =
  | "starting"
  | "listening"
  | "hearing"
  | "thinking"
  | "speaking"
  | "ducked"
  | "ending";

export function callPhase(state: VoiceSpeechState): CallPhase {
  if (state.ending.kind !== "open") return "ending";
  if (state.engine.kind !== "listening") return "starting";
  if (isSpeaking(state.queue)) return state.interrupt === null ? "speaking" : "ducked";
  if (isTurnOpen(state.turn) || state.interrupt !== null) return "hearing";
  if (state.agentWorking || state.pending?.kind === "sent") return "thinking";
  return "listening";
}
