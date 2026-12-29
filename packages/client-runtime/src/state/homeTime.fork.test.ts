// oxlint-disable effecttsgo/global-date -- Local wall-clock instants keep the day boundaries in the test's zone.
import { describe, expect, it } from "vite-plus/test";

import { createHomeTimeMarksCache, homeTimeMarks } from "./homeTime.ts";

const at = (day: number, hour: number, minute: number, second = 0) =>
  new Date(2026, 11, day, hour, minute, second).toISOString();
const items = (createdAts: ReadonlyArray<string>) =>
  createdAts.map((createdAt, index) => ({ id: `item-${index}`, createdAt }));
const TODAY = "2026-12-29";

describe("homeTimeMarks", () => {
  it("marks pauses by length, and a new local day with a divider instead", () => {
    const marks = homeTimeMarks(
      items([
        at(28, 21, 42),
        at(28, 21, 57),
        at(28, 22, 12, 1),
        at(28, 22, 13),
        at(29, 1, 12),
        at(29, 4, 11),
        at(29, 7, 11),
      ]),
      TODAY,
    );
    expect(
      [...marks.values()].map((mark) => [mark.clock, mark.spacing, mark.day?.relative]),
    ).toEqual([
      ["21:42", "turn", "yesterday"],
      ["21:57", "turn", undefined],
      ["22:12", "pause", undefined],
      ["22:13", "turn", undefined],
      ["01:12", "turn", "today"],
      ["04:11", "pause", undefined],
      ["07:11", "long-pause", undefined],
    ]);
    expect(marks.get("item-4")?.day?.key).toBe("2026-12-29");
    expect(homeTimeMarks(items([at(28, 21, 42)]), TODAY, "id-ID").get("item-0")?.clock).toBe(
      "21:42",
    );
  });

  it("names neither today nor yesterday for older days, and shows a past year", () => {
    const marks = homeTimeMarks(
      items([at(27, 9, 0), new Date(2025, 11, 31, 9, 0).toISOString()]),
      TODAY,
    );
    const older = marks.get("item-0")?.day;
    const lastYear = marks.get("item-1")?.day;
    expect(older?.relative).toBeNull();
    expect(older?.date).not.toContain("2026");
    expect(lastYear?.relative).toBeNull();
    expect(lastYear?.date).toContain("2025");
  });

  it("keeps unchanged marks when a message arrives, so only changed rows re-render", () => {
    const marks = createHomeTimeMarksCache();
    const first = marks(items([at(29, 9, 0), at(29, 9, 5)]), TODAY);
    expect(marks(items([at(29, 9, 0), at(29, 9, 5)]), TODAY)).toBe(first);
    const next = marks(items([at(29, 9, 0), at(29, 9, 5), at(29, 11, 0)]), TODAY);
    expect(next.get("item-0")).toBe(first.get("item-0"));
    expect(next.get("item-1")).toBe(first.get("item-1"));
    expect(next.get("item-2")?.spacing).toBe("pause");
  });
});
