const NEAR_SILENCE_MARGIN = 3;
// His quietest speech peaks near 0.035, so a loud room never filters it.
const MAX_NEAR_SILENCE = 0.015;
const WARM_UP_NEAR_SILENCE = 0.001;
const WINDOW_MS = 32;
const WARM_UP_WINDOWS = Math.ceil(2_000 / WINDOW_MS);
const KEPT_WINDOWS = Math.round(10_000 / WINDOW_MS);

export type SegmentVerdict =
  | { readonly kind: "warmingUp"; readonly nearSilent: boolean }
  | {
      readonly kind: "judged";
      readonly floor: number;
      readonly roomNoise: boolean;
      readonly nearSilent: boolean;
    };

export function createNoiseFloor() {
  let quiet: number[] = [];
  return {
    hear(level: number) {
      quiet = [...quiet.slice(1 - KEPT_WINDOWS), level];
    },
    reset() {
      quiet = [];
    },
    judge(peak: number): SegmentVerdict {
      if (quiet.length < WARM_UP_WINDOWS)
        return { kind: "warmingUp", nearSilent: peak < WARM_UP_NEAR_SILENCE };
      const floor = median(quiet);
      const roomNoise = peak < floor * NEAR_SILENCE_MARGIN;
      return { kind: "judged", floor, roomNoise, nearSilent: roomNoise && peak < MAX_NEAR_SILENCE };
    },
  };
}

export function median(values: ReadonlyArray<number>): number {
  return [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)] ?? 0;
}
