import { Asset } from "expo-asset";

import type { VoiceEngine } from "../../../modules/t3-voice-mode";

const CHIMES = {
  start: require("./call-start.wav"),
  end: require("./call-end.wav"),
  sent: require("./home-sent.wav"),
  answered: require("./home-answered.wav"),
} as const;

export type VoiceChime = keyof typeof CHIMES;

/** Plays through the call's engine, so the chime takes the call's route and the echo canceller hears it. */
export async function playVoiceChime(engine: VoiceEngine, sound: VoiceChime): Promise<void> {
  const asset = await Asset.fromModule(CHIMES[sound]).downloadAsync();
  await engine.playChime(asset.localUri ?? asset.uri);
}
