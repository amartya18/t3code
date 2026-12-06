import { appAtomRegistry } from "../../state/atom-registry";
import { voiceSpeechAtom } from "./useVoiceSpeech";
import { voiceLog } from "./voiceDiagnostics";

export const WAVE_LOG = __DEV__;

export function logWave(where: string, change: string) {
  const engine = appAtomRegistry.get(voiceSpeechAtom)?.engine.kind ?? "off";
  voiceLog(`[voice] wave ${where}: ${change} (voice ${engine})`);
}
