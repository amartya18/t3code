import { Asset } from "expo-asset";

import type { VoiceEngine } from "../../../modules/t3-voice-mode";

const CHIMES = {
  start: require("./call-start.wav"),
  end: require("./call-end.wav"),
  sent: require("./home-sent.wav"),
  answered: require("./home-answered.wav"),
} as const;

/** About 9 dB down, for a ring over speech; the engine plays chimes at one fixed volume. */
const SOFT_CHIMES = {
  sent: require("./home-sent-soft.wav"),
  answered: require("./home-answered-soft.wav"),
} as const;

export type VoiceChime = keyof typeof CHIMES;

/** Plays through the call's engine, so the chime takes the call's route and the echo canceller hears it. */
export async function playVoiceChime(
  engine: VoiceEngine,
  sound: VoiceChime,
  soft = false,
): Promise<void> {
  const source =
    soft && (sound === "sent" || sound === "answered") ? SOFT_CHIMES[sound] : CHIMES[sound];
  const asset = await Asset.fromModule(source).downloadAsync();
  await engine.playChime(asset.localUri ?? asset.uri);
}
