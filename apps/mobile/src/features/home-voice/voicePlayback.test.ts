import { describe, expect, it } from "vite-plus/test";

import { playbackRecord, readPlaybackRecord } from "./voicePlayback";

describe("playbackRecord", () => {
  it("keeps how much of each reply Amar heard, counting begun chunks as heard", () => {
    const playing = { kind: "playing", queued: 3, played: 1, complete: true } as const;
    const record = playbackRecord(
      new Map([
        ["whole", { kind: "whole" }],
        ["cut", { kind: "cut", heard: 2, reported: true }],
        ["playing", { ...playing, started: 2 }],
        ["queued", { ...playing, started: 0 }],
      ]),
    );

    expect(record).toEqual({ replies: { whole: "whole", cut: 2, playing: 2, queued: 0 } });
    expect(readPlaybackRecord(JSON.stringify(record))).toEqual(record);
  });

  it("treats a damaged file as no record", () => {
    expect(readPlaybackRecord("{")).toBeNull();
    expect(readPlaybackRecord('{"replies":{"a":"half"}}')).toBeNull();
  });
});
