export const SWEEPS = 2;

const RISE_MS = 10;
const FALL_MS = 100;
const FLOOR = 0.003;
// Measured on an iPhone with voice processing on: speech is about 0.04 typical, 0.12 loud.
const ACTIVE = 0.005;
const QUIET = 0.02;
const LOUD = 0.25;
const MIN_ENERGY = 0.1;

export interface WaveMoment {
  readonly energy: number;
  readonly phase: number;
  readonly sweep: number;
}

export function smoothMicLevel(previous: number, raw: number, dtMs: number): number {
  if (raw === 0) return 0;
  const level = Math.max(0, raw - FLOOR);
  const keep = Math.exp(-dtMs / (level > previous ? RISE_MS : FALL_MS));
  return level + (previous - level) * keep;
}

export function micWaveEnergy(level: number): number {
  "worklet";
  if (level <= ACTIVE) return 0;
  const loudness = Math.log(level / QUIET) / Math.log(LOUD / QUIET);
  return MIN_ENERGY + (1 - MIN_ENERGY) * Math.min(1, Math.max(0, loudness));
}

export const PILL_WAVE = [3, 5, 8, 5, 10, 6, 3, 7, 4, 3];

export const CALL_WAVE = Array.from({ length: 19 }, (_, index) => {
  const contour = PILL_WAVE[index % PILL_WAVE.length]! / 10;
  const hump = Math.sin((Math.PI * (index + 0.5)) / 19);
  return Math.round(30 * (0.35 + 0.65 * contour) * (0.45 + 0.55 * hump));
});

// Reanimated's Babel plugin turns worklet declarations into unhoisted assignments; keep this above waveBar.
function sweepHighlight(sweep: number, at: number): number {
  "worklet";
  if (sweep <= 0 || sweep >= SWEEPS) return 0;
  const head = (sweep % 1) * 1.5 - 0.25;
  return Math.max(0, 1 - Math.abs(at - head) * 5);
}

export function waveBar(
  { energy, phase, sweep }: WaveMoment,
  bar: {
    readonly index: number;
    readonly count: number;
    readonly rest: number;
    readonly peak: number;
  },
): { readonly scale: number; readonly tint: number } {
  "worklet";
  const { index, count, rest, peak } = bar;
  const swing = 0.5 + 0.5 * Math.sin(2 * Math.PI * (phase + index * 0.17));
  const highlight = sweepHighlight(sweep, index / (count - 1));
  return {
    scale: Math.max(rest + (peak - rest) * energy * swing, rest * (1 + 1.6 * highlight)),
    tint: Math.max(energy, highlight),
  };
}

export function callGlow({ energy, sweep }: WaveMoment) {
  "worklet";
  const fade = Math.max(0, Math.min(1, sweep / 0.15, (SWEEPS - sweep) / 0.25));
  const pulse = 0.5 - 0.5 * Math.cos(2 * Math.PI * sweep);
  return {
    opacity: Math.max(0.4 * energy, (0.12 + 0.1 * pulse) * fade),
    scale: 0.35 + 0.52 * energy,
  };
}
