import { Platform } from "react-native";

import { voiceEngine, type VoiceEngineConfig } from "../../../modules/t3-voice-mode";
import { THINKING_FILLERS, type VoiceSpeechConfig } from "./voiceSpeech";
import { voiceSupport } from "./voiceSupport";

export const VOICE_ENGINE_SUPPORT = voiceSupport(
  voiceEngine !== null,
  Platform.OS,
  Platform.Version,
);

/** Whether this build and iOS version have on-device speech; otherwise the call takes typed messages. */
export function isVoiceEngineAvailable(): boolean {
  return VOICE_ENGINE_SUPPORT === "available";
}

export const ECHO_CANCELLATION = true;

export const PARADEE_VOICES = ["af_heart", "bf_isabella", "am_puck", "bm_fable"] as const;
export type ParadeeVoiceId = (typeof PARADEE_VOICES)[number];

export function paradeeVoice(stored: string | undefined): ParadeeVoiceId {
  return PARADEE_VOICES.find((voice) => voice === stored) ?? "af_heart";
}

/** Dev tuning of when the user's turn starts and ends. */
export interface VoiceTuning {
  readonly minSpeechMs: number;
  readonly minSilenceMs: number;
  readonly turnWaitMs: number;
}

export const DEFAULT_VOICE_TUNING: VoiceTuning = {
  minSpeechMs: 150,
  minSilenceMs: 200,
  turnWaitMs: 2_500,
};

export const VOICE_TUNING_RANGE: Record<keyof VoiceTuning, { min: number; max: number }> = {
  minSpeechMs: { min: 0, max: 1_000 },
  minSilenceMs: { min: 200, max: 1_500 },
  turnWaitMs: { min: 1_500, max: 4_000 },
};

export function voiceTuning(stored: Partial<VoiceTuning>): VoiceTuning {
  const clamped = (key: keyof VoiceTuning) => {
    const { min, max } = VOICE_TUNING_RANGE[key];
    return Math.min(max, Math.max(min, stored[key] ?? DEFAULT_VOICE_TUNING[key]));
  };
  return {
    minSpeechMs: clamped("minSpeechMs"),
    minSilenceMs: clamped("minSilenceMs"),
    turnWaitMs: clamped("turnWaitMs"),
  };
}

/** Tuning for the native engine; it holds no policy, so all of this ships over the air. */
export function voiceEngineConfig(voiceId: string, tuning: VoiceTuning): VoiceEngineConfig {
  return {
    vad: { threshold: 0.5, minSpeechMs: tuning.minSpeechMs, minSilenceMs: tuning.minSilenceMs },
    tts: { voiceId, speed: 1 },
    aec: { enabled: ECHO_CANCELLATION },
    logStages: __DEV__,
  };
}

export function voiceSpeechConfig(tuning: VoiceTuning, fillers: boolean): VoiceSpeechConfig {
  return {
    vad: { minSpeechMs: tuning.minSpeechMs, minSilenceMs: tuning.minSilenceMs },
    unfinishedWaitMs: tuning.turnWaitMs,
    voiceBargeIn: ECHO_CANCELLATION,
    fillers: fillers ? THINKING_FILLERS : [],
  };
}
