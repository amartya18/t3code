import { Asset } from "expo-asset";

import type { VoiceEngine } from "../../../modules/t3-voice-mode";

const CHIMES = {
  start: require("./call-start.wav"),
  end: require("./call-end.wav"),
  waiting: require("./call-waiting.wav"),
  offline: require("./call-offline.wav"),
} as const;

export type VoiceChime = keyof typeof CHIMES;

export async function playVoiceChime(engine: VoiceEngine, sound: VoiceChime): Promise<void> {
  const asset = await Asset.fromModule(CHIMES[sound]).downloadAsync();
  await engine.playChime(asset.localUri ?? asset.uri);
}
