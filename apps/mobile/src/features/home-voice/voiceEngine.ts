import { Platform } from "react-native";

import { voiceEngine, type VoiceEngineConfig } from "../../../modules/t3-voice-mode";
import type { TurnConfig } from "./endOfTurn";
import { voiceLog } from "./voiceDiagnostics";
import { voiceSupport } from "./voiceSupport";

export const VOICE_SUPPORT = voiceSupport(voiceEngine !== null, Platform.OS, Platform.Version);

export const PARADEE_VOICES = [
  { id: "af_heart", name: "Heart" },
  { id: "bf_isabella", name: "Isabella" },
  { id: "am_puck", name: "Puck" },
  { id: "bm_fable", name: "Fable" },
] as const;
export type ParadeeVoiceId = (typeof PARADEE_VOICES)[number]["id"];

const VAD = { minSpeechMs: 100, minSilenceMs: 200 };

export const TURN_CONFIG: TurnConfig = { vad: VAD, unfinishedWaitMs: 1_000, sendScore: 0.85 };

export function engineConfig(voiceId: ParadeeVoiceId): VoiceEngineConfig {
  return {
    vad: { threshold: 0.5, ...VAD },
    tts: { voiceId, speed: 1 },
    // Builds from before December 2026 still require `aec`.
    aec: { enabled: true },
    logStages: false,
  };
}

let prepared = false;

export async function prepareVoiceOnce(voiceId: ParadeeVoiceId) {
  if (prepared || voiceEngine === null || VOICE_SUPPORT !== "available") return;
  prepared = true;
  try {
    await voiceEngine.configure(engineConfig(voiceId));
    await voiceEngine.prepare();
  } catch (error) {
    voiceLog(`prepare failed: ${String(error)}`);
  }
}
