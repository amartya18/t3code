import type { VoiceModelPart } from "../../../modules/t3-voice-mode";
import { dropLiveTurn } from "./endOfTurn";
import { isSpeaking } from "./speechQueue";
import type {
  VoiceEngineStatus,
  VoiceSpeechConfig,
  VoiceSpeechEffect,
  VoiceSpeechEvent,
  VoiceSpeechState,
  VoiceSpeechStep,
} from "./voiceSpeech";
import { withTurn } from "./voiceSpeechLine";
import { speakReplies, stopSpeaking } from "./voiceSpeechReplies";
import { andThen, stay } from "./voiceSpeechStep";

const DOWNLOAD_SHARE: Record<VoiceModelPart, readonly [number, number]> = {
  vad: [0, 0.005],
  asr: [0.005, 0.845],
  turn: [0.845, 0.87],
  tts: [0.87, 1],
};

export function onModels(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "models" }>,
): VoiceSpeechStep {
  if (state.engine.kind !== "downloading") return stay(state);
  if (event.state === "ready") return start(state);
  if (event.state === "failed") return stay(withEngine(state, { kind: "downloadFailed" }));
  const [from, to] = event.part === null ? [0, 1] : DOWNLOAD_SHARE[event.part];
  const fraction = Math.max(state.engine.fraction, from + (to - from) * event.fraction);
  return fraction === state.engine.fraction
    ? stay(state)
    : stay(withEngine(state, { kind: "downloading", fraction }));
}

export function onInterruption(state: VoiceSpeechState, phase: "began" | "ended"): VoiceSpeechStep {
  if (phase === "ended") {
    return state.engine.kind === "interrupted"
      ? speakReplies(withEngine(state, { kind: "listening" }))
      : stay(state);
  }
  if (state.engine.kind !== "listening") return stay(state);
  return andThen(silence(state), (next) => stay(withEngine(next, { kind: "interrupted" })));
}

export function onRoute(state: VoiceSpeechState, output: string): VoiceSpeechStep {
  const log: VoiceSpeechEffect = { type: "log", line: `[voice] route: ${output}` };
  if (state.interrupt === null) return { state: { ...state, output }, effects: [log] };
  return {
    state: { ...state, output, interrupt: null, volume: 1 },
    effects: [log, { type: "duck", level: 1 }],
  };
}

export function onError(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "error" }>,
): VoiceSpeechStep {
  const log: VoiceSpeechEffect = {
    type: "log",
    line: `[voice] ${event.code}: ${event.message}`,
  };
  const live = state.engine.kind === "listening" || state.engine.kind === "interrupted";
  if (event.code !== "engine_restart_failed" || !live) return { state, effects: [log] };
  return andThen(silence(state), (next) => ({
    state: withEngine(next, { kind: "failed" }),
    effects: [log],
  }));
}

export function onMuted(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "muted" }>,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const ducked = state.interrupt !== null;
  const settled = ducked ? { ...state, interrupt: null, volume: 1 } : state;
  return andThen(withTurn(settled, event, config), (next) => ({
    state: next,
    effects: [
      { type: "setMuted", muted: event.muted },
      ...(ducked ? [{ type: "duck", level: 1 } as const] : []),
    ],
  }));
}

function silence(state: VoiceSpeechState): VoiceSpeechStep {
  const quiet = { ...state, turn: dropLiveTurn(state.turn) };
  return isSpeaking(state.queue) ? stopSpeaking(quiet, 0) : stay(quiet);
}

export function check(state: VoiceSpeechState): VoiceSpeechStep {
  return { state: withEngine(state, { kind: "checking" }), effects: [{ type: "checkModels" }] };
}

export function download(state: VoiceSpeechState): VoiceSpeechStep {
  return {
    state: withEngine(state, { kind: "downloading", fraction: 0 }),
    effects: [{ type: "download" }],
  };
}

export function start(state: VoiceSpeechState): VoiceSpeechStep {
  return { state: withEngine(state, { kind: "starting" }), effects: [{ type: "start" }] };
}

export function withEngine(state: VoiceSpeechState, engine: VoiceEngineStatus): VoiceSpeechState {
  return { ...state, engine };
}
