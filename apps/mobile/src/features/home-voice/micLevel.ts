import type { VoiceEngineEvents } from "../../../modules/t3-voice-mode";

// Tuned against the engine's raw mic RMS (0 to 1).
/** Time constant of the level's rise toward a louder window. */
export const MIC_RISE_MS = 10;
/** Time constant of the level's fall toward a quieter window. */
export const MIC_FALL_MS = 100;
/** Raw RMS at or below this is room noise and reads as 0. */
export const MIC_FLOOR = 0.003;
/** The hearing circle follows the level once the level above the floor passes this. */
export const MIC_ACTIVE_LEVEL = 0.005;
// Measured on an iPhone with voice processing on: speech is about 0.04 typical, 0.12 loud.
/** Active levels at or below this swing at MIC_MIN_ENERGY. */
export const MIC_QUIET_LEVEL = 0.02;
export const MIC_LOUD_LEVEL = 0.25;
/** The smallest swing while he talks, so quiet speech still shows. */
export const MIC_MIN_ENERGY = 0.1;

/** Smooths toward one raw window `dtMs` after the last, with room noise below the floor removed. */
export function smoothMicLevel(previous: number, raw: number, dtMs: number): number {
  "worklet";
  const level = Math.max(0, raw - MIC_FLOOR);
  const timeMs = level > previous ? MIC_RISE_MS : MIC_FALL_MS;
  const keep = timeMs > 0 ? Math.exp(-Math.max(0, dtMs) / timeMs) : 0;
  return level + (previous - level) * keep;
}

/** How far the hearing circle swells, 0 to 1, from the smoothed mic level. */
export function micEnergy(level: number): number {
  "worklet";
  if (level <= MIC_ACTIVE_LEVEL) return 0;
  const loudness = Math.log(level / MIC_QUIET_LEVEL) / Math.log(MIC_LOUD_LEVEL / MIC_QUIET_LEVEL);
  return MIC_MIN_ENERGY + (1 - MIC_MIN_ENERGY) * Math.min(1, Math.max(0, loudness));
}

export function followMicLevel(
  engine: {
    addListener(
      event: "micLevel",
      listener: (event: VoiceEngineEvents["micLevel"]) => void,
    ): { remove(): void };
  },
  level: { set(value: number): void },
): () => void {
  let smoothed = 0;
  let lastAtMs = Number.NEGATIVE_INFINITY;
  const subscription = engine.addListener("micLevel", (event) => {
    smoothed = event.level === 0 ? 0 : smoothMicLevel(smoothed, event.level, event.atMs - lastAtMs);
    lastAtMs = event.atMs;
    level.set(smoothed);
  });
  return () => {
    subscription.remove();
    level.set(0);
  };
}
