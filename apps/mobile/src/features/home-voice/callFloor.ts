import type { CallPhase } from "./callPhase";
import type { TranscriptLine } from "./voiceTranscript";

export type FloorWord = "listening" | "hearing" | "thinking" | "speaking" | "ending";

export type CallStatus = "offline" | "engineNote" | "muted" | FloorWord;

export function callStatus(
  phase: CallPhase,
  call: { readonly offline: boolean; readonly muted: boolean },
): CallStatus {
  if (call.offline) return "offline";
  if (phase === "starting") return "engineNote";
  const word = phase === "ducked" ? "speaking" : phase;
  const agentHasFloor = word === "speaking" || word === "ending";
  return call.muted && !agentHasFloor ? "muted" : word;
}

/** The circle behind the word: its look alone tells the phases apart, motion only adds to it. */
export interface FloorShape {
  readonly fill: "ring" | "primary" | "neutral";
  readonly scale: number;
  readonly opacity: number;
  readonly breathes: boolean;
  readonly followsMic: boolean;
}

export const FLOOR_SHAPES: Readonly<Record<CallPhase, FloorShape>> = {
  starting: { fill: "ring", scale: 1, opacity: 0.4, breathes: false, followsMic: false },
  listening: { fill: "ring", scale: 1, opacity: 1, breathes: false, followsMic: false },
  hearing: { fill: "primary", scale: 0.85, opacity: 1, breathes: false, followsMic: true },
  thinking: { fill: "neutral", scale: 0.55, opacity: 0.5, breathes: false, followsMic: false },
  speaking: { fill: "neutral", scale: 1, opacity: 1, breathes: true, followsMic: false },
  ducked: { fill: "neutral", scale: 0.9, opacity: 0.55, breathes: false, followsMic: false },
  ending: { fill: "neutral", scale: 1, opacity: 0.2, breathes: false, followsMic: false },
};

export type FloorCaption =
  | { readonly kind: "agent"; readonly text: string; readonly unheard: string }
  | { readonly kind: "user"; readonly text: string };

export function floorCaption(
  phase: CallPhase,
  lines: ReadonlyArray<TranscriptLine>,
): FloorCaption | null {
  const said = lines.filter(
    (line): line is Extract<TranscriptLine, { kind: "agent" | "user" }> =>
      line.kind === "agent" || line.kind === "user",
  );
  const last = (kind?: "agent" | "user") =>
    said.filter((line) => kind === undefined || line.kind === kind).at(-1) ?? null;
  const line =
    phase === "starting" || phase === "hearing"
      ? null
      : phase === "thinking"
        ? last("user")
        : phase === "speaking" || phase === "ducked"
          ? last("agent")
          : last();
  if (line === null) return null;
  if (line.kind === "user") return { kind: "user", text: line.text };
  return { kind: "agent", text: lastSentence(line.text), unheard: line.unheard };
}

const SENTENCE_BREAK = /(?<=[.!?…]["'’”)\]]?)\s+/;

export function lastSentence(text: string): string {
  return (
    text
      .split(SENTENCE_BREAK)
      .map((sentence) => sentence.trim())
      .filter((sentence) => sentence !== "")
      .at(-1) ?? ""
  );
}
