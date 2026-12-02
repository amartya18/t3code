import { describe, expect, it } from "vite-plus/test";

import { callStatus, FLOOR_SHAPES, floorCaption, lastSentence } from "./callFloor";
import type { CallPhase } from "./callPhase";
import type { TranscriptLine } from "./voiceTranscript";

const open = { offline: false, muted: false };

describe("callStatus", () => {
  it("names the floor from the agent's side, keeping 'speaking' while he talks over it", () => {
    const word = (phase: CallPhase) => callStatus(phase, open);
    expect(word("listening")).toBe("listening");
    expect(word("hearing")).toBe("hearing");
    expect(word("thinking")).toBe("thinking");
    expect(word("speaking")).toBe("speaking");
    expect(word("ducked")).toBe("speaking");
    expect(word("ending")).toBe("ending");
  });

  it("shows the engine's note while the voice starts", () => {
    expect(callStatus("starting", open)).toBe("engineNote");
  });

  it("puts reconnecting first, then muted, except while the agent has the floor", () => {
    expect(callStatus("speaking", { offline: true, muted: true })).toBe("offline");
    expect(callStatus("starting", { offline: true, muted: false })).toBe("offline");
    expect(callStatus("listening", { offline: false, muted: true })).toBe("muted");
    expect(callStatus("thinking", { offline: false, muted: true })).toBe("muted");
    expect(callStatus("speaking", { offline: false, muted: true })).toBe("speaking");
    expect(callStatus("ducked", { offline: false, muted: true })).toBe("speaking");
  });
});

describe("FLOOR_SHAPES", () => {
  it("tells every phase apart without motion", () => {
    const stills = Object.values(FLOOR_SHAPES).map(
      ({ fill, scale, opacity }) => `${fill} ${scale} ${opacity}`,
    );
    expect(new Set(stills).size).toBe(stills.length);
  });

  it("breathes only while speaking and follows the mic only while hearing", () => {
    const phases = Object.keys(FLOOR_SHAPES) as CallPhase[];
    expect(phases.filter((phase) => FLOOR_SHAPES[phase].breathes)).toEqual(["speaking"]);
    expect(phases.filter((phase) => FLOOR_SHAPES[phase].followsMic)).toEqual(["hearing"]);
  });
});

describe("floorCaption", () => {
  const lines: ReadonlyArray<TranscriptLine> = [
    { id: "u1", kind: "user", text: "What's on today?" },
    {
      id: "a1",
      kind: "agent",
      text: "You have two meetings. The first is at ten.",
      unheard: "The second is at three.",
    },
    { id: "h1", kind: "homeNote", text: "Home is on it" },
    { id: "u2", kind: "user", text: "Ask Home about the build." },
  ];

  it("shows nothing while he talks, since his words exist only once sent", () => {
    expect(floorCaption("hearing", lines)).toBeNull();
    expect(floorCaption("starting", lines)).toBeNull();
  });

  it("shows his sent line while the agent thinks", () => {
    expect(floorCaption("thinking", lines)).toEqual({
      kind: "user",
      text: "Ask Home about the build.",
    });
  });

  it("shows the sentence being spoken, with what went unheard", () => {
    const expected = {
      kind: "agent",
      text: "The first is at ten.",
      unheard: "The second is at three.",
    };
    expect(floorCaption("speaking", lines)).toEqual(expected);
    expect(floorCaption("ducked", lines)).toEqual(expected);
  });

  it("shows the last line said otherwise, skipping Home's notes", () => {
    expect(floorCaption("listening", lines)).toEqual({
      kind: "user",
      text: "Ask Home about the build.",
    });
    expect(floorCaption("listening", [])).toBeNull();
  });
});

describe("lastSentence", () => {
  it("takes the last sentence, keeping decimals and closing quotes whole", () => {
    expect(lastSentence('Version 2.5 is out. He said "done." Ship it')).toBe("Ship it");
    expect(lastSentence('It said "Version 2.5 is out."')).toBe('It said "Version 2.5 is out."');
    expect(lastSentence('Okay. "Fine."  ')).toBe('"Fine."');
    expect(lastSentence("")).toBe("");
  });
});
