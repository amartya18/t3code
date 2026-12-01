import { describe, expect, it } from "vite-plus/test";

import { createNoiseFloor, nearSilenceLine } from "./noiseFloor";

const WARM = Math.ceil(2_000 / 32);

function heard(levels: ReadonlyArray<number>) {
  const floor = createNoiseFloor();
  for (const level of levels) floor.hear(level);
  return floor;
}

describe("noise floor", () => {
  it("lets every segment through until about 2 s of quiet has been heard", () => {
    const floor = heard(Array(WARM - 1).fill(0.002));

    expect(floor.judge(0.001)).toEqual({ kind: "warmingUp", heardMs: 1984 });
    floor.hear(0.002);
    expect(floor.judge(0.001)).toEqual({ kind: "judged", floor: 0.002, wouldDrop: true });
  });

  it("would drop a segment peaking under 3 times the floor, and keeps one at or above it", () => {
    const floor = heard(Array(WARM).fill(0.002));

    expect(floor.judge(0.0059)).toMatchObject({ wouldDrop: true });
    expect(floor.judge(0.006)).toMatchObject({ wouldDrop: false });
    expect(floor.judge(0.035)).toMatchObject({ wouldDrop: false });
  });

  it("takes the median, so a few loud windows don't lift it", () => {
    const floor = heard([...Array(WARM).fill(0.002), 0.3, 0.3, 0.3]);

    expect(floor.level()).toBe(0.002);
  });

  it("follows the last 10 s of quiet as the room changes", () => {
    const floor = heard([...Array(400).fill(0.02), ...Array(320).fill(0.002)]);

    expect(floor.level()).toBe(0.002);
  });

  it("warms up again after a reset, such as a route change", () => {
    const floor = heard(Array(WARM).fill(0.002));
    floor.reset();

    expect(floor.level()).toBeNull();
    expect(floor.judge(0.001)).toEqual({ kind: "warmingUp", heardMs: 0 });
  });

  it("never drops anything when the room reads as silent", () => {
    const floor = heard(Array(WARM).fill(0));

    expect(floor.judge(0.0001)).toMatchObject({ wouldDrop: false });
  });

  it("logs each segment in one line the next review can grep", () => {
    expect(nearSilenceLine(0.005, { kind: "judged", floor: 0.002, wouldDrop: true }, false)).toBe(
      "[voice] near-silence: peak 0.0050, floor 0.0020, ratio 2.5, would drop yes",
    );
    expect(nearSilenceLine(0.2, { kind: "warmingUp", heardMs: 1200 }, true)).toBe(
      "[voice] near-silence: peak 0.2000, floor warming up (1.2 s of 2 s), over the agent, would drop no",
    );
  });
});
