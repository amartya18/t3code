import { describe, expect, it } from "vite-plus/test";

import { RunId, ThreadId, TurnItemId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { buildThreadFeed } from "../../lib/threadActivity";
import { speechChunks } from "./speakable";
import {
  voiceToolCalls,
  voiceTranscript,
  type SentTranscriptMessage,
  type TranscriptMessage,
} from "./voiceTranscript";

const AT = Date.parse("2026-11-30T15:12:00.000Z");
let clock = 0;
const user = (id: string, text: string, atMs = AT + ++clock): SentTranscriptMessage => ({
  id,
  role: "user",
  text,
  createdAtMs: atMs,
});
const agent = (id: string, text: string, atMs = AT + ++clock): SentTranscriptMessage => ({
  id,
  role: "assistant",
  text,
  createdAtMs: atMs,
});
const queuedLine = (id: string, text: string): TranscriptMessage => ({ id, role: "user", text });

function turnItem(
  id: string,
  atMs: number,
  item:
    | { readonly type: "dynamic_tool"; readonly toolName: string }
    | { readonly type: "reasoning"; readonly text: string }
    | { readonly type: "command_execution"; readonly input: string },
): OrchestrationV2TurnItem {
  const at = DateTime.makeUnsafe(atMs);
  const base = {
    id: TurnItemId.make(id),
    threadId: ThreadId.make("voice-1"),
    runId: RunId.make("run-1"),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed" as const,
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  };
  switch (item.type) {
    case "dynamic_tool":
      return {
        ...base,
        ...item,
        input: { message: "Amar (voice): Has PR 43 merged?" },
        output: {},
      };
    case "command_execution":
      return { ...base, ...item, output: "Workspace preparation completed.", exitCode: 0 };
    case "reasoning":
      return { ...base, ...item, streaming: false } as OrchestrationV2TurnItem;
  }
}

const toolCalls = (items: ReadonlyArray<OrchestrationV2TurnItem>) =>
  voiceToolCalls(
    buildThreadFeed(
      items.map((item, position) => ({
        position,
        visibility: "local" as const,
        sourceThreadId: item.threadId,
        sourceItemId: item.id,
        item,
      })),
    ),
  );

describe("voiceTranscript", () => {
  it("opens an answered call with the caller's opener, and never shows Amar the call's brief", () => {
    expect(
      voiceTranscript(
        [
          user(
            "u",
            "[Call] Home called because x. Amar has heard: Hi. (Written by that agent.)\n\nHey.",
          ),
          agent("a", "On it."),
        ],
        [],
        [],
        null,
        "Hi, the deploy failed.",
      ),
    ).toEqual([
      { id: "call-opener", kind: "agent", text: "Hi, the deploy failed.", unheard: "" },
      { id: "u", kind: "user", text: "Hey." },
      { id: "a", kind: "agent", text: "On it.", unheard: "" },
    ]);
  });

  it("turns Home updates into notes", () => {
    expect(
      voiceTranscript(
        [
          user("u", "Ask Home about PR 43."),
          agent("g", "I've asked Home."),
          user("h", "[Home update] Home replied: PR 43 merged."),
          user("f", '[Home update] "Fix relay" failed.'),
          agent("s", "Home says PR 43 merged."),
        ],
        [],
        [],
        null,
      ),
    ).toEqual([
      { id: "u", kind: "user", text: "Ask Home about PR 43." },
      { id: "g", kind: "agent", text: "I've asked Home.", unheard: "" },
      { id: "h", kind: "peerReply", name: "Home" },
      { id: "f", kind: "peerNote", text: '"Fix relay" failed.' },
      { id: "s", kind: "agent", text: "Home says PR 43 merged.", unheard: "" },
    ]);
  });

  it("shows a calling thread's reply under its name, and hides the call's brief", () => {
    expect(
      voiceTranscript(
        [
          user("u", "[Call] Amar called Fix relay back.\n\nDid the rollback work?"),
          user("h", "[Fix relay update] Fix relay replied: Rolled back."),
        ],
        [],
        [],
        null,
      ),
    ).toEqual([
      { id: "u", kind: "user", text: "Did the rollback work?" },
      { id: "h", kind: "peerReply", name: "Fix relay" },
    ]);
  });

  it("shows a cut reply whole, splitting what Amar heard from what he didn't", () => {
    const text = `${"Home is idle and nothing needs you right now. ".repeat(4)}It will tell you when PR 43 lands.`;
    const [first, ...rest] = speechChunks(text);
    const lines = (heard: number) =>
      voiceTranscript([agent("r", text)], [], [], {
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
    expect(voiceTranscript([user("u", `${note}\n\nWhat's next?`)], [], [], null)).toEqual([
      { id: "u", kind: "user", text: "What's next?" },
    ]);
  });

  it("shows Home's news that went with a note as Home's reply", () => {
    const note =
      '[Voice note] Amar heard your reply only up to "…Home is idle."; the rest didn\'t play.';
    const news = "[Home update] Home replied: PR 43 merged.";
    expect(voiceTranscript([user("h", `${note}\n\n${news}`)], [], [], null)).toEqual([
      { id: "h", kind: "peerReply", name: "Home" },
    ]);
  });

  it("shows each tool call the agent makes where it happened, not its thinking or T3's setup", () => {
    const tools = toolCalls([
      turnItem("prepare", AT + 50, { type: "command_execution", input: "Preparing workspace" }),
      turnItem("think", AT + 150, { type: "reasoning", text: "Home should know." }),
      turnItem("send", AT + 200, { type: "dynamic_tool", toolName: "t3-code.t3_home_send" }),
      turnItem("read", AT + 400, { type: "dynamic_tool", toolName: "t3-code.t3_home_read" }),
    ]);
    const lines = voiceTranscript(
      [
        user("u", "Ask Home whether PR 43 merged.", AT + 100),
        user("h", "[Home update] Home replied: PR 43 merged.", AT + 300),
        agent("a", "Home says PR 43 merged.", AT + 500),
      ],
      tools,
      [],
      null,
    );
    expect(lines.map((line) => `${line.kind}:${line.id}`)).toEqual([
      "user:u",
      "tool:local:voice-1:send",
      "peerReply:h",
      "tool:local:voice-1:read",
      "agent:a",
    ]);
  });

  it("hides the end-call marker, and a reply that is only the marker", () => {
    expect(
      voiceTranscript(
        [user("u", "Bye."), agent("b", "Bye, Amar. [end call]"), agent("m", "[end call]")],
        [],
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
    const lines = voiceTranscript(
      sent,
      [],
      [agent("a7", "Line 7"), queuedLine("q", "Still there?")],
      null,
    );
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
    const queued = [queuedLine("m", "Merge it.")];
    const inThread = [agent("a", "Ready."), user("m", "Merge it.")];

    for (const [sent, outbox] of [
      [[agent("a", "Ready.")], []],
      [[agent("a", "Ready.")], queued],
      [inThread, []],
    ] as const) {
      expect(voiceTranscript(sent, [], outbox, speech)).toEqual([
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

    expect(voiceTranscript(sent, [], [], { own: null, shown })).toEqual([
      { id: "played", kind: "agent", text: "Done. All of it.", unheard: "" },
      { id: "playing", kind: "agent", text: "First part.", unheard: "" },
    ]);
    expect(voiceTranscript(sent, [], [], null).map((line) => line.id)).toEqual([
      "played",
      "playing",
      "queued",
    ]);
  });
});
