import { Asset } from "expo-asset";

import type { VoiceEngine } from "../../../modules/t3-voice-mode";

const CHIMES = {
  start: require("./call-start.wav"),
  end: require("./call-end.wav"),
  waiting: require("./call-waiting.wav"),
  offline: require("./call-offline.wav"),
} as const;

export type VoiceChime = keyof typeof CHIMES;

const uris = new Map<VoiceChime, Promise<string>>();

// A dev build fetches these from Metro, which a dropped network cuts off, so load them while it is up.
export function loadVoiceChimes() {
  for (const sound of Object.keys(CHIMES) as VoiceChime[]) loadChime(sound).catch(() => {});
}

function loadChime(sound: VoiceChime): Promise<string> {
  const loaded = uris.get(sound);
  if (loaded !== undefined) return loaded;
  const uri = Asset.fromModule(CHIMES[sound])
    .downloadAsync()
    .then((asset) => asset.localUri ?? asset.uri);
  uri.catch(() => uris.delete(sound));
  uris.set(sound, uri);
  return uri;
}

export async function playVoiceChime(
  engine: VoiceEngine,
  sound: VoiceChime,
  late: () => boolean,
): Promise<void> {
  const uri = await loadChime(sound);
  if (!late()) await engine.playChime(uri);
}
