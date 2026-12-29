// oxlint-disable effecttsgo/global-date -- Local wall-clock instants keep the day boundaries in the test's zone.
import { describe, expect, it } from "vite-plus/test";

import { homeTimeMarks } from "./homeTime.ts";

const at = (day: number, hour: number, minute: number, second = 0) =>
  new Date(2026, 11, day, hour, minute, second).toISOString();

describe("homeTimeMarks", () => {
  it("marks pauses by length, and a new local day with a divider instead", () => {
    const marks = homeTimeMarks(
      [
        at(28, 21, 42),
        at(28, 21, 57),
        at(28, 22, 12, 1),
        at(28, 22, 13),
        at(29, 1, 12),
        at(29, 4, 11),
        at(29, 7, 11),
      ],
      new Date(2026, 11, 29, 7, 26).getTime(),
    );
    expect(marks.map((mark) => [mark.clock, mark.spacing, mark.day?.relative])).toEqual([
      ["21:42", "turn", "yesterday"],
      ["21:57", "turn", undefined],
      ["22:12", "pause", undefined],
      ["22:13", "turn", undefined],
      ["01:12", "turn", "today"],
      ["04:11", "pause", undefined],
      ["07:11", "long-pause", undefined],
    ]);
    expect(marks[4]?.day?.key).toBe("2026-12-29");
  });

  it("names neither today nor yesterday for older days, and shows a past year", () => {
    const [older, lastYear] = homeTimeMarks(
      [at(27, 9, 0), new Date(2025, 11, 31, 9, 0).toISOString()],
      new Date(2026, 11, 29, 7, 26).getTime(),
    );
    expect(older?.day?.relative).toBeNull();
    expect(older?.day?.date).not.toContain("2026");
    expect(lastYear?.day?.relative).toBeNull();
    expect(lastYear?.day?.date).toContain("2025");
  });
});
