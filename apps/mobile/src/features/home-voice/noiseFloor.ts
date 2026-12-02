export const NEAR_SILENCE_MARGIN = 3;

const WINDOW_MS = 32;
const WARM_UP_MS = 2_000;
const KEPT_WINDOWS = Math.round(10_000 / WINDOW_MS);

export type SegmentVerdict =
  | { readonly kind: "warmingUp"; readonly heardMs: number }
  | { readonly kind: "judged"; readonly floor: number; readonly nearSilent: boolean };

export type SegmentStart = "turn" | "talkOver" | null;

export interface NoiseFloor {
  /** One quiet window's level. */
  readonly hear: (level: number) => void;
  readonly reset: () => void;
  /** The floor, or null while still warming up. */
  readonly level: () => number | null;
  readonly judge: (peak: number) => SegmentVerdict;
}

export function createNoiseFloor(margin = NEAR_SILENCE_MARGIN): NoiseFloor {
  let quiet: number[] = [];
  let heard = 0;
  const level = () => {
    if (heard * WINDOW_MS < WARM_UP_MS) return null;
    const sorted = [...quiet].sort((left, right) => left - right);
    return sorted[Math.floor(sorted.length / 2)]!;
  };
  return {
    hear(window) {
      quiet.push(window);
      if (quiet.length > KEPT_WINDOWS) quiet.shift();
      heard += 1;
    },
    reset() {
      quiet = [];
      heard = 0;
    },
    level,
    judge(peak) {
      const floor = level();
      if (floor === null) return { kind: "warmingUp", heardMs: heard * WINDOW_MS };
      return { kind: "judged", floor, nearSilent: peak < floor * margin };
    },
  };
}

export function nearSilenceLine(
  peak: number,
  verdict: SegmentVerdict,
  started: SegmentStart,
  dropped: boolean,
): string {
  const where =
    started === "talkOver" ? ", over the agent" : started === "turn" ? ", starts a turn" : "";
  const outcome = `${where}, ${dropped ? "dropped" : "kept"}`;
  if (verdict.kind === "warmingUp") {
    return `[voice] near-silence: peak ${peak.toFixed(4)}, floor warming up (${(verdict.heardMs / 1000).toFixed(1)} s of ${WARM_UP_MS / 1000} s)${outcome}`;
  }
  const ratio = verdict.floor > 0 ? (peak / verdict.floor).toFixed(1) : "-";
  return `[voice] near-silence: peak ${peak.toFixed(4)}, floor ${verdict.floor.toFixed(4)}, ratio ${ratio}${outcome}`;
}
