import { appAtomRegistry } from "../../state/atom-registry";
import { voiceSpeechAtom } from "./useVoiceSpeech";
import { voiceDevLog } from "./voiceLogUpload";

/** Dev only: logs the call wave's changes beside the voice's, to catch a wave that sticks. Delete once found. */
export const WAVE_LOG = __DEV__;

export function logWave(where: string, change: string) {
  const engine = appAtomRegistry.get(voiceSpeechAtom)?.engine.kind ?? "off";
  voiceDevLog(`[voice] wave ${where}: ${change} (voice ${engine})`);
}
