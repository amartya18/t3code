import { MessageId, RunId, ThreadId } from "@t3tools/contracts";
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

function work(id: string, minute: number, run: string, itemType: string): ThreadFeedEntry {
  return {
    type: "activity-group",
    id,
    createdAt: at(minute),
    runId: RunId.make(run),
    activities: [{ projectedItem: { item: { type: itemType } } }],
  } as unknown as ThreadFeedEntry;
}

const isVoiceThread = (id: ThreadId) => id === VOICE_A || id === VOICE_B;

const summary = (feed: ReadonlyArray<ThreadFeedEntry>) =>
  feed.map((item) => {
    const card = item.type === "message" ? voiceCallCard(item.message) : undefined;
    return card === undefined ? item.id : { id: item.id, card };
  });

describe("groupVoiceRelays", () => {
  it("gives each call one card and takes Home's answers to it out of the feed", () => {
    const feed = [
      entry("a1", 0, {
        role: "user",
        text: "Amar (voice): Is PR 43 merged?",
        sender: VOICE_A,
        run: "r1",
      }),
      entry("b1", 1, {
        role: "user",
        text: "Amar (voice): Status of the build?",
        sender: VOICE_B,
        run: "r2",
      }),
      work("w1", 1, "r1", "dynamic_tool"),
      entry("x1", 2, { role: "assistant", text: "PR 43 is merged.", run: "r1" }),
      entry("x2", 3, { role: "assistant", text: "The build is green.", run: "r2" }),
      entry("a2", 6, {
        role: "user",
        text: "Amar (voice): Approve the push.",
        sender: VOICE_A,
        run: "r3",
      }),
      entry("x3", 7, { role: "assistant", text: "Approved.", run: "r3" }),
    ];

    expect(summary(groupVoiceRelays(feed, isVoiceThread))).toEqual([
      {
        id: "a1",
        card: { voiceThreadId: VOICE_A, requests: 2, minutes: 6, lastRequest: "Approve the push." },
      },
      {
        id: "b1",
        card: {
          voiceThreadId: VOICE_B,
          requests: 1,
          minutes: 1,
          lastRequest: "Status of the build?",
        },
      },
    ]);
  });

  it("keeps a run that Amar or a watch report also wrote to", () => {
    const feed = [
      entry("u1", 0, { role: "user", text: "Deploy it", run: "r1" }),
      entry("a1", 1, {
        role: "user",
        text: "Amar (voice): Also tag it.",
        sender: VOICE_A,
        run: "r1",
      }),
      entry("x1", 2, { role: "assistant", text: "Deployed and tagged.", run: "r1" }),
      entry("a2", 3, {
        role: "user",
        text: "Amar (voice): Anything else?",
        sender: VOICE_A,
        run: "r2",
      }),
      work("n1", 4, "r2", "notification"),
      entry("x2", 5, { role: "assistant", text: "The worker finished.", run: "r2" }),
    ];

    expect(summary(groupVoiceRelays(feed, isVoiceThread))).toEqual([
      "u1",
      expect.objectContaining({ id: "a1" }),
      "x1",
      "n1",
      "x2",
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
