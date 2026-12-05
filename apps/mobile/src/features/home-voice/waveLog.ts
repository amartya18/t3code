import { appAtomRegistry } from "../../state/atom-registry";
import { voiceSpeechAtom } from "./useVoiceSpeech";
import { voiceLog } from "./voiceDiagnostics";

/** Dev only: logs the call wave's changes beside the voice's, to catch a wave that sticks. Delete once found. */
export const WAVE_LOG = __DEV__;

export function logWave(where: string, change: string) {
  const engine = appAtomRegistry.get(voiceSpeechAtom)?.engine.kind ?? "off";
  voiceLog(`[voice] wave ${where}: ${change} (voice ${engine})`);
}
