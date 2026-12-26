import { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { groupVoiceRelays, voiceCallCard } from "./groupVoiceRelays";

const HOME = ThreadId.make("home");
const VOICE_A = ThreadId.make("voice-a");
const VOICE_B = ThreadId.make("voice-b");
const WORKER = ThreadId.make("worker");
const UNLOADED = ThreadId.make("voice-unloaded");

const at = (minute: number) => new Date(Date.UTC(2026, 10, 26, 10, minute)).toISOString();

function entry(
  id: string,
  minute: number,
  input:
    | { readonly role: "assistant"; readonly text: string; readonly run?: string }
    | {
        readonly role: "user";
        readonly text: string;
        readonly sender?: ThreadId;
        readonly run?: string;
      },
): ThreadFeedEntry {
  const sender = input.role === "user" ? input.sender : undefined;
  return {
    type: "message",
    id,
    createdAt: at(minute),
    message: {
      id: MessageId.make(id),
      role: input.role,
      text: input.text,
      attachments: [],
      runId: input.run === undefined ? null : RunId.make(input.run),
      streaming: false,
      visibility: "local",
      sourceThreadId: HOME,
      createdAt: at(minute),
      updatedAt: at(minute),
      ...(sender === undefined ? {} : { senderThreadId: sender, createdBy: "agent" as const }),
    },
  };
}

function work(
  id: string,
  minute: number,
  run: string,
  itemType: string,
  toolLike = itemType !== "notification",
): ThreadFeedEntry {
  return {
    type: "activity-group",
    id,
    createdAt: at(minute),
    runId: RunId.make(run),
    activities: [{ toolLike, prominent: false, projectedItem: { item: { type: itemType } } }],
  } as unknown as ThreadFeedEntry;
}

function render(id: string, minute: number, run: string): ThreadFeedEntry {
  return { type: "html-render", id, createdAt: at(minute), runId: RunId.make(run) } as never;
}

const relay = (id: string, minute: number, run: string, text: string, sender = VOICE_A) =>
  entry(id, minute, { role: "user", text: `Amar (voice): ${text}`, sender, run });
const reply = (id: string, minute: number, run: string, text: string) =>
  entry(id, minute, { role: "assistant", text, run });

const isVoiceThread = (id: ThreadId) => id === VOICE_A || id === VOICE_B;

const summary = (feed: ReadonlyArray<ThreadFeedEntry>) =>
  feed.map((item) => {
    const card = item.type === "message" ? voiceCallCard(item.message) : undefined;
    if (card === undefined) return item.id;
    const { voiceThreadId, requests, at, preview } = card;
    return { id: item.id, voiceThreadId, requests, at, preview };
  });

describe("groupVoiceRelays", () => {
  it("gives each call one card at its newest line and takes Home's answers to it out of the feed", () => {
    const feed = [
      relay("a1", 0, "r1", "Is PR 43 merged?"),
      relay("b1", 1, "r2", "Status of the build?", VOICE_B),
      work("w1", 1, "r1", "dynamic_tool"),
      reply("x1", 2, "r1", "PR 43 is merged."),
      reply("x2", 3, "r2", "The build is green."),
      entry("u1", 4, { role: "user", text: "Thanks", run: "r4" }),
      relay("a2", 6, "r3", "Approve the push."),
    ];

    expect(summary(groupVoiceRelays(feed, isVoiceThread))).toEqual([
      {
        id: "b1",
        voiceThreadId: VOICE_B,
        requests: 1,
        at: at(3),
        preview: { home: true, text: "The build is green." },
      },
      "u1",
      {
        id: "a1",
        voiceThreadId: VOICE_A,
        requests: 2,
        at: at(6),
        preview: { home: false, text: "Approve the push." },
      },
    ]);
  });

  it("moves the card to an answer Home gives after hang-up, previewing its first line as plain text", () => {
    const call = [
      relay("a1", 0, "r1", "Is PR 43 merged?"),
      reply("x1", 1, "r1", "Let me check."),
      entry("u1", 5, { role: "user", text: "Deploy it", run: "r2" }),
      reply("x2", 6, "r2", "Deployed."),
    ];
    const late = [
      ...call,
      reply(
        "x3",
        9,
        "r1",
        "**PR 43** is [merged](https://github.com/x/pull/43).\n\nCI is green too.",
      ),
    ];

    expect(summary(groupVoiceRelays(call, isVoiceThread))).toEqual([
      expect.objectContaining({
        id: "a1",
        at: at(1),
        preview: { home: true, text: "Let me check." },
      }),
      "u1",
      "x2",
    ]);
    expect(summary(groupVoiceRelays(late, isVoiceThread))).toEqual([
      "u1",
      "x2",
      expect.objectContaining({
        id: "a1",
        at: at(9),
        preview: { home: true, text: "PR 43 is merged." },
      }),
    ]);
  });

  it("keeps what a relayed run shows besides replies and tool work", () => {
    const feed = [
      relay("a1", 0, "r1", "Show me the chart."),
      work("w1", 1, "r1", "dynamic_tool"),
      render("chart", 2, "r1"),
      work("ask", 3, "r1", "user_input_request"),
      work("oops", 4, "r1", "error", false),
      reply("x1", 5, "r1", "Here it is."),
    ];

    expect(summary(groupVoiceRelays(feed, isVoiceThread))).toEqual([
      "chart",
      "ask",
      "oops",
      expect.objectContaining({ id: "a1", at: at(5) }),
    ]);
  });

  it("keeps a run that starts before the loaded feed, or that Amar or a watch report also wrote to", () => {
    const feed = [
      reply("x0", 0, "r0", "Looking into it."),
      relay("a0", 1, "r0", "Also check the logs."),
      reply("x1", 2, "r0", "Logs are clean."),
      entry("u1", 3, { role: "user", text: "Deploy it", run: "r1" }),
      relay("a1", 4, "r1", "Also tag it."),
      reply("x2", 5, "r1", "Deployed and tagged."),
      relay("a2", 6, "r2", "Anything else?"),
      work("n1", 7, "r2", "notification"),
      reply("x3", 8, "r2", "The worker finished."),
    ];

    expect(summary(groupVoiceRelays(feed, isVoiceThread))).toEqual([
      "x0",
      "x1",
      "u1",
      "x2",
      expect.objectContaining({ id: "a0", at: at(6) }),
      "n1",
      "x3",
    ]);
  });

  it("never groups messages from other agents or from Amar", () => {
    const feed = [
      entry("w1", 0, { role: "user", text: "Worker finished.", sender: WORKER, run: "r1" }),
      entry("w2", 1, { role: "user", text: "Worker failed.", sender: WORKER, run: "r2" }),
      entry("u1", 2, { role: "user", text: "Thanks", run: "r3" }),
    ];

    expect(groupVoiceRelays(feed, isVoiceThread)).toBe(feed);
  });

  it("leaves a relay whose sender is not loaded yet as a normal message", () => {
    const feed = [
      entry("x1", 0, { role: "user", text: "Amar (voice): Hello?", sender: UNLOADED, run: "r1" }),
      entry("x2", 1, { role: "assistant", text: "Hi.", run: "r1" }),
    ];

    expect(groupVoiceRelays(feed, isVoiceThread)).toBe(feed);
  });
});
