import { describe, expect, it } from "vite-plus/test";

import { callStatus } from "./callStatus";

describe("callStatus", () => {
  it("names who has the floor, leaving the engine's start to its own note", () => {
    expect(callStatus("listening", false, false)).toBe("listening");
    expect(callStatus("hearing", false, false)).toBe("hearing");
    expect(callStatus("ducked", false, false)).toBe("ducked");
    expect(callStatus("starting", false, false)).toBeNull();
    expect(callStatus(null, false, false)).toBeNull();
  });

  it("shows mute in place of his side only, since the agent can still speak", () => {
    for (const phase of ["listening", "hearing", "thinking", null] as const) {
      expect(callStatus(phase, true, false)).toBe("muted");
    }
    for (const phase of ["speaking", "ducked", "ending"] as const) {
      expect(callStatus(phase, true, false)).toBe(phase);
    }
  });

  it("shows a lost connection over everything", () => {
    for (const phase of ["starting", "speaking", "ending", null] as const) {
      expect(callStatus(phase, true, true)).toBe("reconnecting");
    }
  });
});
