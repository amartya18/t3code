import { describe, expect, it } from "vite-plus/test";

import type { CallPhase } from "./callPhase";
import { callCaption, captionTail, orbPose, type OrbPose } from "./orbPose";
import type { TranscriptLine } from "./voiceTranscript";

const OPEN = { muted: false, offline: false };

function reducedMotionFrame(pose: OrbPose) {
  return [
    pose.orbScale,
    pose.orbOpacity,
    pose.orbTone,
    pose.ringRestOpacity,
    pose.thinkingArc,
  ].join();
}

describe("orbPose", () => {
  it("lights the ring and recedes the orb while he has the floor", () => {
    const hearing = orbPose("hearing", OPEN);
    const listening = orbPose("listening", OPEN);
    expect(hearing.ringRestOpacity).toBeGreaterThan(0.5);
    expect(hearing.orbScale).toBeLessThan(listening.orbScale);
    expect(hearing.orbOpacity).toBeLessThan(listening.orbOpacity);
  });

  it("lights the orb and rests the ring while the agent speaks, so echo can't light it", () => {
    const speaking = orbPose("speaking", OPEN);
    expect(speaking.orbOpacity).toBe(1);
    expect(speaking.ringRestOpacity).toBe(0);
    expect(speaking.ringFollowsMic).toBe(false);
    expect(speaking.swellDepth).toBeGreaterThan(0);
    expect(speaking.swellDepth).toBeLessThanOrEqual(0.03);
  });

  it("keeps the receded pose when he talks over the agent, with a smaller swell", () => {
    const ducked = orbPose("ducked", OPEN);
    expect(reducedMotionFrame(ducked)).toBe(reducedMotionFrame(orbPose("hearing", OPEN)));
    expect(ducked.swellDepth).toBeGreaterThan(0);
    expect(ducked.swellDepth).toBeLessThan(orbPose("speaking", OPEN).swellDepth);
  });

  it("shows each of who-has-the-floor's poses differently when still", () => {
    const phases: ReadonlyArray<CallPhase> = [
      "starting",
      "listening",
      "hearing",
      "thinking",
      "speaking",
      "ending",
    ];
    const poses = new Set(phases.map((phase) => reducedMotionFrame(orbPose(phase, OPEN))));
    expect(poses.size).toBe(phases.length);
  });

  it("moves only while the agent's audio plays or it thinks", () => {
    for (const phase of ["starting", "listening", "hearing", "ending"] as const) {
      const pose = orbPose(phase, OPEN);
      expect(pose.swellDepth).toBe(0);
      expect(pose.thinkingArc).toBe(false);
    }
    expect(orbPose("thinking", OPEN).thinkingArc).toBe(true);
  });

  it("turns the ring off while muted, whoever has the floor", () => {
    for (const phase of ["listening", "hearing", "speaking"] as const) {
      const pose = orbPose(phase, { muted: true, offline: false });
      expect(pose.ringRestOpacity).toBe(0);
      expect(pose.ringFollowsMic).toBe(false);
      expect(pose.orbOpacity).toBe(orbPose(phase, OPEN).orbOpacity);
    }
  });

  it("greys and stills the orb while offline", () => {
    const pose = orbPose("speaking", { muted: false, offline: true });
    expect(pose.orbTone).toBe("grey");
    expect(pose.swellDepth).toBe(0);
    expect(pose.thinkingArc).toBe(false);
  });
});

const user = (text: string): TranscriptLine => ({ id: text, kind: "user", text });
const agent = (text: string, unheard = ""): TranscriptLine => ({
  id: text,
  kind: "agent",
  text,
  unheard,
});

describe("callCaption", () => {
  it("is empty while he talks", () => {
    expect(callCaption([user("Hi"), agent("Hello")], "hearing")).toBeNull();
  });

  it("shows his line once sent, then the agent's as it is spoken", () => {
    expect(callCaption([agent("Hello"), user("What's next?")], "thinking")).toEqual({
      kind: "user",
      text: "What's next?",
      unheard: "",
    });
    expect(callCaption([user("What's next?"), agent("Lunch at noon.")], "speaking")).toEqual({
      kind: "agent",
      text: "Lunch at noon.",
      unheard: "",
    });
  });

  it("keeps a cut reply's unheard rest apart", () => {
    expect(callCaption([agent("First part.", "Second part.")], "listening")).toEqual({
      kind: "agent",
      text: "First part.",
      unheard: "Second part.",
    });
  });

  it("skips Home notes and tool rows, which live in the transcript", () => {
    const lines: ReadonlyArray<TranscriptLine> = [
      user("Ask Home"),
      { id: "note", kind: "homeNote", text: "Deploy failed" },
      { id: "reply", kind: "homeReply" },
    ];
    expect(callCaption(lines, "listening")?.text).toBe("Ask Home");
  });

  it("is empty before anyone speaks", () => {
    expect(callCaption([], "listening")).toBeNull();
  });
});

describe("captionTail", () => {
  it("keeps a short line whole", () => {
    expect(captionTail("Lunch at noon.", 40)).toBe("Lunch at noon.");
  });

  it("shows a long line's end from a word start", () => {
    const tail = captionTail("one two three four five six seven", 12);
    expect(tail).toBe("…six seven");
  });
});
