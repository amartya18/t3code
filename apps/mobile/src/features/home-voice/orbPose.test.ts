import { describe, expect, it } from "vite-plus/test";

import type { CallPhase } from "./callPhase";
import {
  callCaption,
  captionChars,
  captionTail,
  ORB_REACH,
  orbPose,
  type OrbPose,
} from "./orbPose";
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

  it("sets listening, thinking and speaking far enough apart to tell from one still frame", () => {
    const listening = orbPose("listening", OPEN);
    const thinking = orbPose("thinking", OPEN);
    const speaking = orbPose("speaking", OPEN);
    expect(speaking.orbOpacity - listening.orbOpacity).toBeGreaterThanOrEqual(0.5);
    expect(speaking.orbScale - listening.orbScale).toBeGreaterThanOrEqual(0.1);
    expect(listening.orbOpacity - thinking.orbOpacity).toBeGreaterThanOrEqual(0.15);
  });

  it("keeps every pose inside the ring, swell included", () => {
    const phases: ReadonlyArray<CallPhase> = [
      "starting",
      "listening",
      "hearing",
      "ducked",
      "thinking",
      "speaking",
      "ending",
    ];
    for (const phase of phases) {
      const pose = orbPose(phase, OPEN);
      expect(pose.orbScale * (1 + pose.swellDepth)).toBeLessThanOrEqual(ORB_REACH);
    }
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
  const CHARS = 60;

  it("is empty while he talks", () => {
    expect(callCaption([user("Hi"), agent("Hello")], "hearing", CHARS)).toBeNull();
  });

  it("shows his line once sent, then the agent's as it is spoken", () => {
    expect(callCaption([agent("Hello"), user("What's next?")], "thinking", CHARS)).toEqual({
      text: "What's next?",
      unheard: "",
      live: false,
    });
    expect(callCaption([user("What's next?"), agent("Lunch at noon.")], "speaking", CHARS)).toEqual(
      { text: "Lunch at noon.", unheard: "", live: true },
    );
  });

  it("is live only while the agent's audio plays, so a finished line doesn't read as live", () => {
    const lines = [agent("Lunch at noon.")];
    expect(callCaption(lines, "speaking", CHARS)?.live).toBe(true);
    expect(callCaption(lines, "ducked", CHARS)?.live).toBe(true);
    for (const phase of ["listening", "thinking", "starting"] as const) {
      expect(callCaption(lines, phase, CHARS)?.live).toBe(false);
    }
  });

  it("keeps the agent's goodbye live while the call ends", () => {
    expect(callCaption([user("That's all, bye."), agent("Bye!")], "ending", CHARS)?.live).toBe(
      true,
    );
    expect(callCaption([agent("Bye!"), user("That's all, bye.")], "ending", CHARS)?.live).toBe(
      false,
    );
  });

  it("keeps a cut reply's unheard rest apart", () => {
    expect(callCaption([agent("First part.", "Second part.")], "listening", CHARS)).toEqual({
      text: "First part.",
      unheard: "Second part.",
      live: false,
    });
  });

  it("shows the end of a long spoken line", () => {
    const line = "word ".repeat(40) + "and the newest words";
    const caption = callCaption([agent(line)], "speaking", CHARS);
    expect(caption?.text.endsWith("and the newest words")).toBe(true);
    expect(caption?.text.length).toBeLessThanOrEqual(CHARS + 1);
  });

  it("skips Home notes and tool rows, which live in the transcript", () => {
    const lines: ReadonlyArray<TranscriptLine> = [
      user("Ask Home"),
      { id: "note", kind: "homeNote", text: "Deploy failed" },
      { id: "reply", kind: "homeReply" },
    ];
    expect(callCaption(lines, "listening", CHARS)?.text).toBe("Ask Home");
  });

  it("is empty before anyone speaks", () => {
    expect(callCaption([], "listening", CHARS)).toBeNull();
  });
});

describe("captionChars", () => {
  it("holds about 60 characters across a 390 pt phone's caption", () => {
    expect(captionChars(342, 21)).toBeGreaterThanOrEqual(50);
    expect(captionChars(342, 21)).toBeLessThanOrEqual(64);
  });

  it("holds more on a wider screen", () => {
    expect(captionChars(700, 21)).toBeGreaterThan(captionChars(342, 21));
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
