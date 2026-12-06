import { Platform } from "react-native";

import { voiceEngine, type VoiceEngineConfig } from "../../../modules/t3-voice-mode";
import type { VoiceSession } from "./voiceSession";
import type { VoiceSpeechConfig } from "./voiceSpeech";
import { voiceSupport } from "./voiceSupport";

/** Dev builds only: types instead of speaking, for simulators whose speech models crash. */
const TYPED_VOICE = process.env.EXPO_PUBLIC_T3_TYPED_VOICE === "1" && __DEV__;

export const VOICE_ENGINE_SUPPORT = TYPED_VOICE
  ? "unavailable"
  : voiceSupport(voiceEngine !== null, Platform.OS, Platform.Version);

export function isVoiceEngineAvailable(): boolean {
  return VOICE_ENGINE_SUPPORT === "available";
}

/** A typed session has no voice to load, so it is live from its start. */
export function liveSince(session: Pick<VoiceSession, "liveAtMs" | "startedAtMs">): number | null {
  return session.liveAtMs ?? (isVoiceEngineAvailable() ? null : session.startedAtMs);
}

const ECHO_CANCELLATION = true;

export const PARADEE_VOICES = ["af_heart", "bf_isabella", "am_puck", "bm_fable"] as const;
export type ParadeeVoiceId = (typeof PARADEE_VOICES)[number];

export function paradeeVoice(stored: string | undefined): ParadeeVoiceId {
  return PARADEE_VOICES.find((voice) => voice === stored) ?? "af_heart";
}

export interface VoiceTuning {
  readonly minSpeechMs: number;
  readonly minSilenceMs: number;
  readonly turnWaitMs: number;
  readonly sendScore: number;
}

export const DEFAULT_VOICE_TUNING: VoiceTuning = {
  minSpeechMs: 150,
  minSilenceMs: 200,
  turnWaitMs: 1_000,
  sendScore: 0.85,
};

export const VOICE_TUNING_RANGE: Record<keyof VoiceTuning, { min: number; max: number }> = {
  minSpeechMs: { min: 0, max: 1_000 },
  minSilenceMs: { min: 200, max: 1_500 },
  turnWaitMs: { min: 1_000, max: 4_000 },
  sendScore: { min: 0.5, max: 0.95 },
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
    sendScore: clamped("sendScore"),
  };
}

/** Tuning for the native engine; it holds no policy, so all of this ships over the air. */
export function voiceEngineConfig(
  voiceId: string,
  tuning: Pick<VoiceTuning, "minSpeechMs" | "minSilenceMs">,
): VoiceEngineConfig {
  return {
    vad: { threshold: 0.5, minSpeechMs: tuning.minSpeechMs, minSilenceMs: tuning.minSilenceMs },
    tts: { voiceId, speed: 1 },
    aec: { enabled: ECHO_CANCELLATION },
    logStages: __DEV__,
  };
}

export function voiceSpeechConfig(tuning: VoiceTuning): VoiceSpeechConfig {
  return {
    vad: { minSpeechMs: tuning.minSpeechMs, minSilenceMs: tuning.minSilenceMs },
    unfinishedWaitMs: tuning.turnWaitMs,
    sendScore: tuning.sendScore,
  };
}
