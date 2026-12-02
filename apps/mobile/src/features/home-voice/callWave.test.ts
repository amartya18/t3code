import { describe, expect, it } from "vite-plus/test";

import type { VoiceEngineEvents } from "../../../modules/t3-voice-mode";
import {
  callGlow,
  callWaveHeights,
  DUCKED_AGENT,
  followMicLevel,
  MIC_FALL_MS,
  MIC_FLOOR,
  MIC_LOUD_LEVEL,
  MIC_MIN_ENERGY,
  micWaveEnergy,
  smoothMicLevel,
  SWEEPS,
  waveBar,
  waveVoices,
  type WaveMoment,
} from "./callWave";

const COUNT = 29;
const REST = 0.1;
const idle: WaveMoment = { energy: 0, ripple: 0, agent: 0, agentRipple: 0, sweep: SWEEPS };

function bars(moment: WaveMoment) {
  return Array.from({ length: COUNT }, (_, index) => waveBar(moment, index, COUNT, REST, 1));
}

function brightest(moment: WaveMoment): number {
  const tints = bars(moment).map((bar) => bar.mic);
  return tints.indexOf(Math.max(...tints));
}

describe("callWaveHeights", () => {
  it("peaks in the middle and stays within the tallest bar", () => {
    const heights = callWaveHeights(COUNT, 30);
    expect(heights).toHaveLength(COUNT);
    expect(Math.max(...heights)).toBeLessThanOrEqual(30);
    expect(heights[0]!).toBeLessThan(Math.max(...heights.slice(10, 19)));
  });
});

describe("waveVoices", () => {
  it("shows the agent alone on its turn, so echo never paints his colour on it", () => {
    expect(waveVoices("speaking", false)).toEqual({ mic: 0, agent: 1 });
    expect(waveVoices("ending", false)).toEqual({ mic: 0, agent: 1 });
  });

  it("shows his mic over the agent dimmed to a third while he talks over it", () => {
    expect(waveVoices("ducked", false)).toEqual({ mic: 1, agent: DUCKED_AGENT });
  });

  it("rests while the agent thinks and follows his mic otherwise", () => {
    expect(waveVoices("thinking", false)).toEqual({ mic: 0, agent: 0 });
    for (const phase of ["starting", "listening", "hearing", null] as const) {
      expect(waveVoices(phase, false)).toEqual({ mic: 1, agent: 0 });
    }
  });

  it("rests while reconnecting, whoever had the floor", () => {
    for (const phase of ["listening", "hearing", "speaking", "ducked", null] as const) {
      expect(waveVoices(phase, true)).toEqual({ mic: 0, agent: 0 });
    }
  });
});

describe("waveBar", () => {
  it("rests as grey dots when idle, whatever the ripple", () => {
    for (const ripple of [0, 0.3, 7.25]) {
      expect(bars({ ...idle, ripple, agentRipple: ripple })).toEqual(
        Array.from({ length: COUNT }, () => ({ scale: REST, mic: 0, agent: 0 })),
      );
    }
  });

  it("turns blue and ripples while he talks", () => {
    const live = { ...idle, energy: 1, ripple: 0.2 };
    expect(bars(live).every((bar) => bar.mic === 1 && bar.agent === 0)).toBe(true);
    const later = bars({ ...live, ripple: 0.6 });
    expect(bars(live).some((bar, index) => bar.scale !== later[index]!.scale)).toBe(true);
    expect(bars(live).every((bar) => bar.scale >= REST && bar.scale <= 1)).toBe(true);
  });

  it("swings in the agent's colour while it speaks, and repeats each cycle", () => {
    const speaking = { ...idle, agent: 1, agentRipple: 0.3 };
    expect(bars(speaking).every((bar) => bar.agent === 1 && bar.mic === 0)).toBe(true);
    expect(Math.max(...bars(speaking).map((bar) => bar.scale))).toBeGreaterThan(0.5);
    expect(bars(speaking).every((bar) => bar.scale >= REST && bar.scale <= 1)).toBe(true);
    const later = bars({ ...speaking, agentRipple: 0.5 });
    expect(bars(speaking).some((bar, index) => bar.scale !== later[index]!.scale)).toBe(true);
    const next = bars({ ...speaking, agentRipple: 1.3 });
    bars(speaking).forEach((bar, index) => expect(next[index]!.scale).toBeCloseTo(bar.scale, 9));
  });

  it("swings lower when ducked, with his voice drawn in blue over it", () => {
    const tallest = (moment: WaveMoment) => Math.max(...bars(moment).map((bar) => bar.scale));
    const ducked = { ...idle, agent: DUCKED_AGENT, agentRipple: 0.3 };
    expect(tallest(ducked)).toBeLessThan(tallest({ ...ducked, agent: 1 }));
    expect(bars({ ...ducked, energy: 1 }).every((bar) => bar.mic === 1)).toBe(true);
  });

  it("sweeps the highlight left to right twice, then rests", () => {
    const pass = [0.2, 0.4, 0.6].map((sweep) => brightest({ ...idle, sweep }));
    expect(pass[0]!).toBeLessThan(pass[1]!);
    expect(pass[1]!).toBeLessThan(pass[2]!);
    expect(brightest({ ...idle, sweep: 1.4 })).toBe(pass[1]);
    expect(bars({ ...idle, sweep: SWEEPS })).toEqual(bars(idle));
  });

  it("grows the highlighted dot without reaching a talking bar's height", () => {
    const sweeping = bars({ ...idle, sweep: 0.5 });
    const top = Math.max(...sweeping.map((bar) => bar.scale));
    expect(top).toBeGreaterThan(REST);
    expect(top).toBeLessThan(0.5);
  });
});

describe("callGlow", () => {
  it("is dark when idle", () => {
    expect(callGlow(idle).opacity).toBe(0);
  });

  it("rises while he talks", () => {
    const live = callGlow({ energy: 1, sweep: SWEEPS });
    expect(live.opacity).toBeGreaterThan(0.3);
    expect(live.scale).toBeGreaterThan(callGlow(idle).scale);
  });

  it("glows low through the sweep and fades out by its end", () => {
    expect(callGlow({ ...idle, sweep: 0.5 }).opacity).toBeGreaterThan(0.1);
    expect(callGlow({ ...idle, sweep: 1.5 }).opacity).toBeGreaterThan(0.1);
    expect(callGlow({ ...idle, sweep: SWEEPS - 0.01 }).opacity).toBeLessThan(0.01);
    expect(callGlow({ ...idle, sweep: 0 }).opacity).toBe(0);
  });
});

describe("mic level", () => {
  const WINDOW_MS = 32;
  const SPEECH = 0.05;

  function settle(level: number, raw: number, ms: number): number {
    let next = level;
    for (let at = 0; at < ms; at += WINDOW_MS) next = smoothMicLevel(next, raw, WINDOW_MS);
    return next;
  }

  it("lights the wave on the first window of speech and never on room noise", () => {
    expect(micWaveEnergy(smoothMicLevel(0, SPEECH, WINDOW_MS))).toBeGreaterThan(0);
    expect(micWaveEnergy(settle(0, MIC_FLOOR, 2_000))).toBe(0);
    expect(micWaveEnergy(settle(0, MIC_FLOOR * 2, 2_000))).toBe(0);
  });

  it("holds through a pause between words and settles soon after speech stops", () => {
    const talking = settle(0, SPEECH, 500);
    expect(micWaveEnergy(settle(talking, 0.001, 150))).toBeGreaterThan(0);
    expect(micWaveEnergy(settle(talking, 0.001, 500))).toBe(0);
  });

  it("swings further the louder he speaks, fully at loud speech", () => {
    const swing = (raw: number) => micWaveEnergy(settle(0, raw, 500));
    expect(swing(0.01)).toBe(MIC_MIN_ENERGY);
    expect(swing(0.03)).toBeLessThan(swing(0.06));
    expect(swing(MIC_LOUD_LEVEL + MIC_FLOOR)).toBeCloseTo(1, 6);
    expect(swing(0.5)).toBe(1);
  });

  it("shows plainly whether he speaks quietly, normally or loudly", () => {
    const swing = (raw: number) => micWaveEnergy(settle(0, raw, 500));
    expect(swing(0.15) - swing(0.044)).toBeGreaterThan(0.3);
    expect(swing(0.044) - swing(0.02)).toBeGreaterThan(0.25);
  });

  it("falls by e over the fall time", () => {
    const talking = smoothMicLevel(0, SPEECH, Number.POSITIVE_INFINITY);
    expect(smoothMicLevel(talking, 0, MIC_FALL_MS)).toBeCloseTo(talking / Math.E, 6);
  });

  it("writes the smoothed level to the wave until stopped, dropping at once when the mic goes quiet", () => {
    let listener: ((event: VoiceEngineEvents["micLevel"]) => void) | null = null;
    const engine = {
      addListener: (_event: "micLevel", next: (event: VoiceEngineEvents["micLevel"]) => void) => {
        listener = next;
        return { remove: () => (listener = null) };
      },
    };
    const written: number[] = [];
    const stop = followMicLevel(engine, { set: (value) => written.push(value) });
    const hear = (level: number, atMs: number) => listener?.({ level, atMs });

    hear(SPEECH, 1_000);
    hear(SPEECH / 2, 1_032);
    hear(0, 1_040);
    expect(written).toEqual([
      SPEECH - MIC_FLOOR,
      smoothMicLevel(SPEECH - MIC_FLOOR, SPEECH / 2, 32),
      0,
    ]);

    stop();
    expect(listener).toBeNull();
    expect(written.at(-1)).toBe(0);
  });
});
