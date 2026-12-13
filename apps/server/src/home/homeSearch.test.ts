import { describe, expect, it } from "vite-plus/test";

import { HOME_SEARCH_TEXT_MAX, rankHomeSearch, type HomeSearchDoc } from "./homeSearch.ts";

const doc = (text: string, at: string, title = "Home"): HomeSearchDoc => ({
  threadId: `thread:${title}` as HomeSearchDoc["threadId"],
  title,
  from: "home",
  at,
  text,
});

describe("rankHomeSearch", () => {
  it("ranks by distinct query words matched at a word's start, then newest", () => {
    const docs = [
      doc("Kestrel moved to port 3104.", "2026-12-01T00:00:00.000Z"),
      doc("Port 3105 is Linden's.", "2026-12-03T00:00:00.000Z"),
      doc("Reported a passport bug.", "2026-12-04T00:00:00.000Z"),
      doc("Merging the ports change.", "2026-12-02T00:00:00.000Z", "Kestrel"),
    ];
    const ranked = rankHomeSearch(docs, "Kestrel ports", 5);
    expect(ranked.map((match) => match.text)).toEqual([
      "Merging the ports change.",
      "Kestrel moved to port 3104.",
      "Port 3105 is Linden's.",
    ]);
    expect(rankHomeSearch(docs, "kestrel", 1).map((match) => match.text)).toEqual([
      "Merging the ports change.",
    ]);
    expect(rankHomeSearch(docs, "port", 2, true).map((match) => match.text)).toEqual([
      "Kestrel moved to port 3104.",
      "Merging the ports change.",
    ]);
  });

  it("returns a hit whole up to the cap, and only a longer one cut and marked truncated", () => {
    const whole = `audit ${"x".repeat(HOME_SEARCH_TEXT_MAX - 6)}`;
    const long = `${whole}y`;
    const [first, second] = rankHomeSearch(
      [doc(whole, "2026-12-02T00:00:00.000Z"), doc(long, "2026-12-01T00:00:00.000Z")],
      "audit",
      5,
    );
    expect(first).toEqual(doc(whole, "2026-12-02T00:00:00.000Z"));
    expect(second).toMatchObject({ text: whole, truncated: true });
  });
});
