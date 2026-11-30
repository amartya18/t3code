import { describe, expect, it } from "vite-plus/test";

import { speechChunks } from "./speakable";
import { voiceTranscript, type TranscriptMessage } from "./voiceTranscript";

const user = (id: string, text: string): TranscriptMessage => ({ id, role: "user", text });
const agent = (id: string, text: string): TranscriptMessage => ({ id, role: "assistant", text });

describe("voiceTranscript", () => {
  it("turns Home updates into notes", () => {
    expect(
      voiceTranscript(
        [
          user("u", "Ask Home about PR 43."),
          agent("g", "I've asked Home."),
          user("h", "[Home update] Home replied: PR 43 merged."),
          user("f", '[Home update] "Fix relay" finished: done'),
          agent("s", "Home says PR 43 merged."),
        ],
        [],
        null,
      ),
    ).toEqual([
      { id: "u", kind: "user", text: "Ask Home about PR 43." },
      { id: "g", kind: "agent", text: "I've asked Home.", unheard: "" },
      { id: "h", kind: "homeReply" },
      { id: "f", kind: "homeNote", text: '"Fix relay" finished: done' },
      { id: "s", kind: "agent", text: "Home says PR 43 merged.", unheard: "" },
    ]);
  });

  it("shows a cut reply whole, splitting what Amar heard from what he didn't", () => {
    const text = `${"Home is idle and nothing needs you right now. ".repeat(4)}It will tell you when PR 43 lands.`;
    const [first, ...rest] = speechChunks(text);
    const lines = (heard: number) =>
      voiceTranscript([agent("r", text)], [], {
        own: null,
        shown: new Map([["r", { kind: "cut", heard }]]),
      });

    expect(rest.length).toBeGreaterThan(0);
    expect(lines(1)).toEqual([{ id: "r", kind: "agent", text: first, unheard: rest.join(" ") }]);
    expect(lines(0)).toEqual([
      { id: "r", kind: "agent", text: "", unheard: [first, ...rest].join(" ") },
    ]);
  });

  it("never shows Amar the note the phone added for the agent", () => {
    const note = '[Voice note] Amar didn\'t hear your reply that starts "Home is idle…".';
    expect(voiceTranscript([user("u", `${note}\n\nWhat's next?`)], [], null)).toEqual([
      { id: "u", kind: "user", text: "What's next?" },
    ]);
  });

  it("hides the end-call marker, and a reply that is only the marker", () => {
    expect(
      voiceTranscript(
        [user("u", "Bye."), agent("b", "Bye, Amar. [end call]"), agent("m", "[end call]")],
        [],
        null,
      ),
    ).toEqual([
      { id: "u", kind: "user", text: "Bye." },
      { id: "b", kind: "agent", text: "Bye, Amar.", unheard: "" },
    ]);
  });

  it("appends queued messages once and keeps every line", () => {
    const sent = Array.from({ length: 8 }, (_, index) => agent(`a${index}`, `Line ${index}`));
    const lines = voiceTranscript(sent, [agent("a7", "Line 7"), user("q", "Still there?")], null);
    expect(lines.map((line) => line.id)).toEqual([
      "a0",
      "a1",
      "a2",
      "a3",
      "a4",
      "a5",
      "a6",
      "a7",
      "q",
    ]);
    expect(lines.at(-1)).toEqual({ id: "q", kind: "user", text: "Still there?" });
  });

  it("shows his own line in place of its outbox and thread copies", () => {
    const speech = {
      own: { text: "Merge it.", messageId: "m" },
      shown: new Map([["a", { kind: "whole" } as const]]),
    };
    const queued = [user("m", "Merge it.")];
    const inThread = [agent("a", "Ready."), user("m", "Merge it.")];

    for (const [sent, outbox] of [
      [[agent("a", "Ready.")], []],
      [[agent("a", "Ready.")], queued],
      [inThread, []],
    ] as const) {
      expect(voiceTranscript(sent, outbox, speech)).toEqual([
        { id: "a", kind: "agent", text: "Ready.", unheard: "" },
        { id: "m", kind: "user", text: "Merge it." },
      ]);
    }
  });

  it("shows a reply as far as the voice has spoken it, and all of it without a voice", () => {
    const sent = [
      agent("played", "Done. All of it."),
      agent("playing", "First part. Second part."),
      agent("queued", "Not yet."),
    ];
    const shown = new Map([
      ["played", { kind: "whole" } as const],
      ["playing", { kind: "spoken", text: "First part." } as const],
    ]);

    expect(voiceTranscript(sent, [], { own: null, shown })).toEqual([
      { id: "played", kind: "agent", text: "Done. All of it.", unheard: "" },
      { id: "playing", kind: "agent", text: "First part.", unheard: "" },
    ]);
    expect(voiceTranscript(sent, [], null).map((line) => line.id)).toEqual([
      "played",
      "playing",
      "queued",
    ]);
  });
});
