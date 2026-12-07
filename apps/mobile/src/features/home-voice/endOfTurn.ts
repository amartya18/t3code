import type { Call } from "./voiceSpeech";

const RESCORE_MS = 500;
export const PRE_ROLL_MS = 400;

export interface TurnConfig {
  readonly vad: { readonly minSpeechMs: number; readonly minSilenceMs: number };
  readonly unfinishedWaitMs: number;
  readonly sendScore: number;
}

interface Speech {
  readonly startMs: number;
  readonly cutMs: number;
}

type Paused = Speech & {
  readonly kind: "paused";
  readonly endMs: number;
  readonly endedAtMs: number;
  readonly scoresAsked: number;
  readonly scoringToMs: number | null;
};

export type Mic =
  | { readonly kind: "idle" }
  | { readonly kind: "muted" }
  | (Speech & { readonly kind: "speaking" })
  | Paused;

export interface Heard {
  readonly text: string;
  readonly messageId: string;
}

export interface Piece {
  readonly fromMs: number;
  readonly heard: Heard | null;
}

export interface VadEvent {
  readonly type: "vad";
  readonly speaking: boolean;
  readonly speechMs: number;
  readonly atMs: number;
}

export function isTalking(mic: Mic): boolean {
  return mic.kind === "speaking" || mic.kind === "paused";
}

export function isTurnOpen(state: Call["state"]): boolean {
  return isTalking(state.mic) || state.pieces.length > 0;
}

/** Drops what he is saying, but not a line he finished that still waits for its words. */
export function dropTurn({ state }: Call) {
  const { mic } = state;
  if (mic.kind !== "speaking" && mic.kind !== "paused") return;
  state.mic = { kind: "idle" };
  state.pieces = state.pieces.filter((piece) => piece.fromMs < mic.startMs - PRE_ROLL_MS);
}

export function onVad(call: Call, event: VadEvent) {
  const { state } = call;
  const { mic } = state;
  if (event.speaking) {
    if (mic.kind === "idle") {
      const startMs = event.speechMs;
      state.mic = { kind: "speaking", startMs, cutMs: startMs - PRE_ROLL_MS };
    } else if (mic.kind === "paused") {
      state.mic = { kind: "speaking", startMs: mic.startMs, cutMs: mic.cutMs };
    }
    return;
  }
  if (mic.kind !== "speaking") return;
  const { speechMs: endMs, atMs: endedAtMs } = event;
  score(call, { ...mic, kind: "paused", endMs, endedAtMs, scoresAsked: 0, scoringToMs: null }, 0);
}

export function onTurnTick(call: Call, atMs: number) {
  const { state, config } = call;
  const { mic } = state;
  if (mic.kind !== "paused") return;
  const waitedMs = atMs - mic.endedAtMs;
  if (waitedMs >= config.unfinishedWaitMs + config.vad.minSpeechMs) {
    transcribeRest(call, mic);
    state.mic = { kind: "idle" };
  } else if (mic.scoringToMs === null && waitedMs >= mic.scoresAsked * RESCORE_MS) {
    score(call, mic, waitedMs);
  }
}

function score({ state, effects }: Call, mic: Paused, waitedMs: number) {
  const toMs = mic.endMs + waitedMs;
  state.mic = { ...mic, scoresAsked: mic.scoresAsked + 1, scoringToMs: toMs };
  effects.push({ type: "scoreTurn", fromMs: mic.startMs, toMs });
}

export function onScored(call: Call, toMs: number, probability: number) {
  const { state, config } = call;
  const { mic } = state;
  if (mic.kind !== "paused" || mic.scoringToMs !== toMs) return;
  transcribeRest(call, mic);
  state.mic =
    probability >= config.sendScore
      ? { kind: "idle" }
      : { ...mic, cutMs: mic.endMs, scoringToMs: null };
}

function transcribeRest({ state, effects }: Call, mic: Paused) {
  if (mic.cutMs >= mic.endMs) return;
  state.pieces = [...state.pieces, { fromMs: mic.cutMs, heard: null }];
  effects.push({ type: "transcribe", fromMs: mic.cutMs, toMs: mic.endMs });
}

export function onTranscribed({ state }: Call, fromMs: number, heard: Heard) {
  state.pieces = state.pieces.map((piece) =>
    piece.fromMs === fromMs && piece.heard === null ? { fromMs, heard } : piece,
  );
}

export function takeLine({ state }: Call): Heard | null {
  const heard = state.pieces.flatMap((piece) => piece.heard ?? []);
  const last = heard.at(-1);
  if (isTalking(state.mic) || last === undefined || heard.length < state.pieces.length) return null;
  state.pieces = [];
  const text = heard.flatMap((piece) => piece.text.trim() || []).join(" ");
  return { text, messageId: last.messageId };
}
