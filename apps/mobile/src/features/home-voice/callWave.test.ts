import { expect, it } from "vite-plus/test";

import { callGlow, micWaveEnergy, smoothMicLevel, SWEEPS, waveBar } from "./callWave";

const COUNT = 19;
const REST = 0.1;
const idle = { energy: 0, phase: 0, sweep: SWEEPS };
const bars = (moment: typeof idle) =>
  Array.from({ length: COUNT }, (_, index) =>
    waveBar(moment, { index, count: COUNT, rest: REST, peak: 1 }),
  );

function energyAfter(raw: number, ms: number, from = 0) {
  let level = from;
  for (let at = 0; at < ms; at += 32) level = smoothMicLevel(level, raw, 32);
  return micWaveEnergy(level);
}

it("rests dark and grey when nobody talks, whatever the phase", () => {
  expect(bars({ ...idle, phase: 7.3 }).every((bar) => bar.scale === REST && bar.tint === 0)).toBe(
    true,
  );
  expect(callGlow(idle).opacity).toBe(0);
});

it("moves with his voice, further the louder he speaks, and never with room noise", () => {
  expect(energyAfter(0.006, 2_000)).toBe(0);
  expect(energyAfter(0.05, 32)).toBeGreaterThan(0);
  expect(energyAfter(0.044, 500) - energyAfter(0.02, 500)).toBeGreaterThan(0.25);
  expect(energyAfter(0.5, 500)).toBe(1);
  expect(callGlow({ ...idle, energy: 1 }).opacity).toBeGreaterThan(0.3);
});

it("holds through a pause between words, and drops at once when the mic goes quiet", () => {
  expect(energyAfter(0.001, 150, 0.047)).toBeGreaterThan(0);
  expect(energyAfter(0.001, 500, 0.047)).toBe(0);
  expect(smoothMicLevel(0.047, 0, 1)).toBe(0);
});

it("sweeps a highlight left to right for a sent line, twice", () => {
  const brightest = (sweep: number) => {
    const tints = bars({ ...idle, sweep }).map((bar) => bar.tint);
    return tints.indexOf(Math.max(...tints));
  };
  expect(brightest(0.2)).toBeLessThan(brightest(0.6));
  expect(brightest(1.4)).toBe(brightest(0.4));
  expect(callGlow({ ...idle, sweep: 0.5 }).opacity).toBeGreaterThan(0.1);
});
