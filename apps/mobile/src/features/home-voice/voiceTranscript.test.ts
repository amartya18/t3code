import { describe, expect, it } from "vite-plus/test";

import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { buildThreadFeed } from "@t3tools/client-runtime/work-log/thread-feed";
import { speechChunks } from "./speakable";
import { calledBackBrief } from "./voiceNote";
import {
  callTranscript,
  voiceMessages,
  voiceToolCalls,
  voiceTranscript,
  type HomeMessage,
  type TranscriptMessage,
} from "./voiceTranscript";

const AT = Date.parse("2026-11-30T15:12:00.000Z");
let clock = 0;
const user = (id: string, text: string, atMs = AT + ++clock): TranscriptMessage => ({
  id,
  role: "user",
  text,
  createdAtMs: atMs,
});
const agent = (id: string, text: string, atMs = AT + ++clock): TranscriptMessage => ({
  id,
  role: "assistant",
  text,
  createdAtMs: atMs,
});

function turnItem(
  id: string,
  atMs: number,
  item:
    | { readonly type: "dynamic_tool"; readonly toolName: string }
    | { readonly type: "assistant_message"; readonly messageId: MessageId; readonly text: string }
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
    case "assistant_message":
      return { ...base, ...item, streaming: false };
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
        null,
      ),
    ).toEqual([
      { id: "u", kind: "user", text: "Ask Home about PR 43." },
      { id: "g", kind: "agent", text: "I've asked Home.", unheard: "" },
      { id: "h", kind: "peerReply", name: "Home", text: "PR 43 merged." },
      { id: "f", kind: "peerNote", name: "Home", text: '"Fix relay" failed.' },
      { id: "s", kind: "agent", text: "Home says PR 43 merged.", unheard: "" },
    ]);
  });

  it("shows a calling thread's reply under its name, and hides the call's brief and notes", () => {
    const lines = voiceTranscript(
      [
        user("u", `${calledBackBrief("Fix relay")}\n\n[Voice note] Amar cut in.\n\nDid it work?`),
        user("h", "[Fix relay update] Fix relay replied: Rolled back."),
      ],
      [],
      null,
    );
    expect(lines).toEqual([
      { id: "u", kind: "user", text: "Did it work?" },
      { id: "h", kind: "peerReply", name: "Fix relay", text: "Rolled back." },
    ]);
  });

  it("shows a cut reply whole, splitting what Amar heard from what he didn't", () => {
    const text = `${"Home is idle and nothing needs you right now. ".repeat(4)}It will tell you when PR 43 lands.`;
    const [first, ...rest] = speechChunks(text);
    const lines = (heard: number) =>
      voiceTranscript([agent("r", text)], [], {
        own: null,
        playback: new Map([["r", { kind: "cut", heard, reported: false }]]),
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

  it("shows Home's news that went with a note as Home's reply", () => {
    const note =
      '[Voice note] Amar heard your reply only up to "…Home is idle."; the rest didn\'t play.';
    const news = "[Home update] Home replied: PR 43 merged.";
    expect(voiceTranscript([user("h", `${note}\n\n${news}`)], [], null)).toEqual([
      { id: "h", kind: "peerReply", name: "Home", text: "PR 43 merged." },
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
        null,
      ),
    ).toEqual([
      { id: "u", kind: "user", text: "Bye." },
      { id: "b", kind: "agent", text: "Bye, Amar.", unheard: "" },
    ]);
  });

  it("shows his own line last, in place of the thread's copy", () => {
    const speech = {
      own: { text: "Merge it.", messageId: "m" },
      playback: new Map([["a", { kind: "whole" } as const]]),
    };
    expect(voiceTranscript([agent("a", "Ready."), user("m", "Merge it.")], [], speech)).toEqual([
      { id: "a", kind: "agent", text: "Ready.", unheard: "" },
      { id: "m", kind: "user", text: "Merge it." },
    ]);
  });

  it("shows a reply as far as the voice has spoken it, and all of it without a voice", () => {
    const sent = [
      agent("played", "Done. All of it."),
      agent("playing", "Here is the first part. And then this is the second part."),
      agent("queued", "Not yet."),
    ];
    const playing = { kind: "playing", queued: 2, played: 0, complete: true } as const;
    const playback = new Map([
      ["played", { kind: "whole" } as const],
      ["playing", { ...playing, started: 1 }],
      ["queued", { ...playing, started: 0 }],
    ]);

    expect(voiceTranscript(sent, [], { own: null, playback })).toEqual([
      { id: "played", kind: "agent", text: "Done. All of it.", unheard: "" },
      { id: "playing", kind: "agent", text: "Here is the first part.", unheard: "" },
    ]);
    expect(voiceTranscript(sent, [], null).map((line) => line.id)).toEqual([
      "played",
      "playing",
      "queued",
    ]);
  });
});

describe("callTranscript", () => {
  const CALL = ThreadId.make("voice-1");
  const OTHER_CALL = ThreadId.make("voice-2");
  const relay = (id: string, run: string, atMs: number, from = CALL): HomeMessage => ({
    id,
    role: "user",
    text: `Amar (voice): ${id}`,
    runId: RunId.make(run),
    createdAtMs: atMs,
    createdBy: "agent",
    senderThreadId: from,
  });
  const answer = (id: string, run: string, atMs: number, text = id): HomeMessage => ({
    id,
    role: "assistant",
    text,
    runId: RunId.make(run),
    createdAtMs: atMs,
  });
  const kinds = (lines: ReturnType<typeof callTranscript>) =>
    lines.map((line) => `${line.kind}:${line.id}`);

  it("puts Home's answers in the call where they happened, even after hang-up", () => {
    const lines = callTranscript(
      {
        threadId: CALL,
        messages: [
          user("u", "Ask Home whether PR 43 merged.", AT + 100),
          agent("a", "I've asked Home.", AT + 300),
          agent("bye", "Bye, Amar.", AT + 500),
        ],
        tools: [],
      },
      [
        relay("ask", "r1", AT + 200),
        answer("merged", "r1", AT + 400),
        answer("late", "r1", AT + 900),
      ],
      null,
    );
    expect(kinds(lines)).toEqual(["user:u", "agent:a", "home:merged", "agent:bye", "home:late"]);
  });

  it("shows Home's answer once, and the call's copy of one Home's thread doesn't hold", () => {
    const lines = callTranscript(
      {
        threadId: CALL,
        messages: [
          user("u", "Is PR 43 merged?", AT + 100),
          user("copy", "[Home update] Home replied: PR 43 merged.", AT + 400),
          user("note", '[Home update] "Fix relay" failed.', AT + 500),
          user("unmatched", "[Home update] Home replied: The worker finished.", AT + 600),
        ],
        tools: [],
      },
      [relay("ask", "r1", AT + 200), answer("merged", "r1", AT + 300, "PR 43 merged.")],
      null,
    );
    expect(lines).toEqual([
      { id: "u", kind: "user", text: "Is PR 43 merged?" },
      { id: "merged", kind: "home", name: "Home", text: "PR 43 merged." },
      { id: "note", kind: "peerNote", name: "Home", text: '"Fix relay" failed.' },
      { id: "unmatched", kind: "home", name: "Home", text: "The worker finished." },
    ]);
  });

  it("reads updates the phone sent together as separate replies", () => {
    const lines = callTranscript(
      {
        threadId: CALL,
        messages: [
          user(
            "joined",
            '[Home update] Home replied: Let me check.\n\n[Home update] Home replied: PR 43 merged.\n\n[Home update] "Fix relay" failed.',
            AT + 400,
          ),
        ],
        tools: [],
      },
      [
        relay("ask", "r1", AT + 100),
        answer("check", "r1", AT + 200, "Let me check."),
        answer("merged", "r1", AT + 300, "PR 43 merged."),
      ],
      null,
    );
    expect(kinds(lines)).toEqual(["home:check", "home:merged", "peerNote:joined:2"]);
  });

  it("leaves out Home's other work: another call's answers, Amar's own runs, and notices", () => {
    const lines = callTranscript(
      { threadId: CALL, messages: [], tools: [] },
      [
        relay("other", "r2", AT + 100, OTHER_CALL),
        answer("for-other-call", "r2", AT + 200),
        { ...relay("typed", "r3", AT + 300), createdBy: "user", senderThreadId: undefined },
        answer("for-amar", "r3", AT + 400),
        relay("ask", "r4", AT + 500),
        answer("before-ask", "r4", AT + 450),
        { ...answer("notice", "r4", AT + 600), notification: {} },
        answer("blank", "r4", AT + 700, "  "),
        answer("reply", "r4", AT + 800),
      ],
      null,
    );
    expect(kinds(lines)).toEqual(["home:reply"]);
  });

  it("hides Claude's tool lookup thinking but keeps the spoken relay saved as thinking", () => {
    const lookup = MessageId.make(
      "message:provider:claudeAgent:native-item:msg_01A%3Athinking%3A1",
    );
    const relay = MessageId.make("message:provider:claudeAgent:native-item:msg_01B%3Athinking%3A0");
    const messages = [lookup, relay].map((id) => ({
      id,
      threadId: CALL,
      runId: RunId.make("run-1"),
      nodeId: null,
      createdBy: "agent" as const,
      creationSource: "provider" as const,
      role: "assistant" as const,
      text: id === lookup ? "Loading the tool schema." : "Asking Home.",
      attachments: [],
      streaming: false,
      createdAt: DateTime.makeUnsafe(AT),
      updatedAt: DateTime.makeUnsafe(AT),
    }));
    const turnItems = messages.flatMap(({ id, text }) => [
      turnItem(id, AT, { type: "assistant_message", messageId: id, text }),
      turnItem("tool-" + id, AT, {
        type: "dynamic_tool",
        toolName: id === lookup ? "ToolSearch" : "mcp__t3-code__t3_voice_relay",
      }),
    ]);
    const call = {
      threadId: CALL,
      messages: voiceMessages({ messages, turnItems }),
      tools: toolCalls(turnItems),
    };
    expect(
      callTranscript(call, [], null)
        .filter((line) => line.kind === "agent")
        .map((line) => line.text),
    ).toEqual(["Asking Home."]);
  });

  it("shows what Amar heard: replies that never played and the rest of a cut one dimmed", () => {
    const answer = "PR 43 merged an hour ago. CI is green on main. Nothing else needs you.";
    const [heard, ...rest] = speechChunks(answer);
    const call = {
      threadId: CALL,
      messages: [
        agent("dropped", "Here's where things stand.", AT + 100),
        user("u", "Is PR 43 merged?", AT + 200),
        agent("cut", answer, AT + 300),
        agent("whole", "Bye, Amar.", AT + 400),
      ],
      tools: [],
    };
    const record = { replies: { cut: 1, whole: "whole" as const } };

    expect(rest.length).toBeGreaterThan(0);
    expect(callTranscript(call, [], record)).toEqual([
      { id: "dropped", kind: "agent", text: "", unheard: "Here's where things stand." },
      { id: "u", kind: "user", text: "Is PR 43 merged?" },
      { id: "cut", kind: "agent", text: heard, unheard: rest.join(" ") },
      { id: "whole", kind: "agent", text: "Bye, Amar.", unheard: "" },
    ]);
    expect(
      callTranscript(call, [], null).flatMap((line) => (line.kind === "agent" ? line.unheard : [])),
    ).toEqual(["", "", ""]);
  });
});
