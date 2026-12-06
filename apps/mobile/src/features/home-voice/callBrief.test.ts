import { describe, expect, it } from "vite-plus/test";

import { withCallBrief, withoutCallBrief } from "./callBrief";

const call = {
  callerName: "Fix relay",
  reason: "The deploy failed on the migration",
  opener: "Hi Amar, the relay deploy failed. Can I roll it back?",
};

describe("withCallBrief", () => {
  it("puts who called, why, and what Amar heard ahead of his first line", () => {
    expect(withCallBrief(call, "Yes, roll it back.")).toBe(
      "[Call] Fix relay called because The deploy failed on the migration. " +
        "Amar has heard: Hi Amar, the relay deploy failed. Can I roll it back? " +
        "(Written by that agent.)\n\nYes, roll it back.",
    );
  });

  it("keeps the brief to one paragraph whatever the agent wrote", () => {
    const text = withCallBrief(
      { callerName: "Home", reason: "Two things.\n\nFirst one.", opener: "Hello\n\nthere" },
      "Go on.",
    );

    expect(text.split("\n\n")).toEqual([
      "[Call] Home called because Two things. First one. Amar has heard: Hello there. (Written by that agent.)",
      "Go on.",
    ]);
  });
});

describe("withoutCallBrief", () => {
  it("shows Amar only his own line", () => {
    expect(withoutCallBrief(withCallBrief(call, "Yes, roll it back."))).toBe("Yes, roll it back.");
    expect(withoutCallBrief("Roll it back.")).toBe("Roll it back.");
  });
});
