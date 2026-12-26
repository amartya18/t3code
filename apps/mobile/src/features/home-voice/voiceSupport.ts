export type VoiceSupport = "available" | "unsafeIos" | "unavailable";

/** Core ML's CPU library (libBNNS) crashes FluidAudio's speech on iOS 26.4 and later, 26.6 and 27 included. */
export function voiceSupport(
  hasEngine: boolean,
  os: string,
  version: string | number,
): VoiceSupport {
  if (!hasEngine || os !== "ios") return "unavailable";
  const [major = 0, minor = 0] = String(version).split(".").map(Number);
  return major > 26 || (major === 26 && minor >= 4) ? "unsafeIos" : "available";
}

/** Whether turning GPT-Live off gets past this problem. */
export function regularVoiceHelps(support: VoiceSupport, problem: string): boolean {
  return support === "available" && problem !== "denied";
}
