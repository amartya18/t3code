import { AgentCallId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { QueuedThreadMessage } from "../../state/thread-outbox";
import type { HomeView, LaunchedThread } from "./homeView";
import type { VoiceModeSettings } from "./voiceSettings";

const outbox = vi.hoisted(() => ({
  queued: [] as QueuedThreadMessage[],
  failNext: false,
  ids: 0,
}));

vi.stubGlobal("__DEV__", false);
vi.mock("./voiceDiagnostics", () => ({ voiceLog: () => {} }));
const voiceServerConfig = Atom.make({
  providers: [
    { instanceId: "claudeAgent", enabled: true },
    { instanceId: "claudeVoice", enabled: true },
    { instanceId: "claudeVoiceThinking", enabled: true },
  ],
});
vi.mock("../../state/server", () => ({
  serverEnvironment: { configValueAtom: () => voiceServerConfig },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${++outbox.ids}` }));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  createEnvironmentRpcCommand: () => ({}),
  runAtomCommand: async () => {},
}));
vi.mock("../../state/thread-outbox", () => ({
  enqueueThreadOutboxMessage: async (message: QueuedThreadMessage) => {
    if (outbox.failNext) {
      outbox.failNext = false;
      throw new Error("disk full");
    }
    outbox.queued.push(message);
  },
}));

const { appAtomRegistry } = await import("../../state/atom-registry");
const {
  endVoiceSession,
  sendPeerNews,
  sendVoiceMessage,
  startVoiceSession,
  takePeerUpdates,
  toggleVoiceSpeaker,
  voiceSessionAtom,
} = await import("./voiceSession");

const START = Date.parse("2026-11-27T12:00:00.000Z");
const settings = {
  environmentId: EnvironmentId.make("env"),
  projectId: ProjectId.make("voice"),
  modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
  thinking: false,
} as unknown as VoiceModeSettings;
const home = { environmentId: settings.environmentId, threadId: ThreadId.make("home:1") };

const relay = (state: LaunchedThread["state"]): LaunchedThread => ({
  key: "env:home-launched:relay",
  title: "Fix relay",
  runId: "run-1",
  state,
  finishedAtMs: state === "failed" ? START + 60_000 : null,
});
const view = (state: LaunchedThread["state"]): HomeView => ({
  homeActive: false,
  homeNeedsInput: false,
  messages: [],
  threads: [relay(state)],
});

function start() {
  startVoiceSession({
    settings,
    peer: home,
    peerName: "Home",
    view: view("running"),
    nowMs: START,
  });
  return appAtomRegistry.get(voiceSessionAtom)!.thread;
}

beforeEach(() => {
  outbox.queued = [];
  endVoiceSession();
});

describe("a voice session", () => {
  it("starts every call on the earpiece, whatever the last call chose", () => {
    start();
    toggleVoiceSpeaker();
    expect(appAtomRegistry.get(voiceSessionAtom)!.speaker).toBe(true);
    toggleVoiceSpeaker();
    toggleVoiceSpeaker();
    endVoiceSession();

    start();
    expect(appAtomRegistry.get(voiceSessionAtom)!.speaker).toBe(false);
  });

  it("opens silent, and Amar's first line creates the thread", async () => {
    const thread = start();
    expect(outbox.queued).toEqual([]);

    await sendVoiceMessage(thread, settings, "What's Home up to?");
    await sendVoiceMessage(thread, settings, "And PR 43?");
    expect(outbox.queued.map((message) => [message.text, message.creation?.projectId])).toEqual([
      ["What's Home up to?", "voice"],
      ["And PR 43?", undefined],
    ]);
    expect(outbox.queued[0]!.threadId).toBe(thread.threadId);
  });

  it("holds Home's updates until his first line, then gives each once", async () => {
    const thread = start();
    expect(takePeerUpdates(thread, view("failed"))).toEqual([]);

    await sendVoiceMessage(thread, settings, "Hey.");
    expect(takePeerUpdates(thread, view("failed"))).toEqual(['[Home update] "Fix relay" failed.']);
    expect(takePeerUpdates(thread, view("failed"))).toEqual([]);
  });

  it("queues Home's news behind the voice agent's turn", async () => {
    const thread = start();
    await sendPeerNews(thread, "[Home update] Home replied: PR 43 merged.");
    expect(outbox.queued.map((message) => [message.text, message.dispatchMode])).toEqual([
      ["[Home update] Home replied: PR 43 merged.", "queue"],
    ]);
  });

  it("lets the next line create the thread when the first could not be queued", async () => {
    const thread = start();
    outbox.failNext = true;
    await expect(sendVoiceMessage(thread, settings, "Hello?")).rejects.toThrow("disk full");

    await sendVoiceMessage(thread, settings, "Hello again.");
    expect(outbox.queued.map((message) => message.creation?.projectId)).toEqual(["voice"]);
  });

  it("briefs the voice agent about an answered call with Amar's first line, typed or spoken", async () => {
    startVoiceSession({
      settings,
      peer: { environmentId: settings.environmentId, threadId: ThreadId.make("relay") },
      peerName: "Fix relay",
      view: view("running"),
      nowMs: START,
      call: {
        callId: AgentCallId.make("4f1c3a52-1d0e-4a8b-9a51-3c2d7e6f8a90"),
        callerName: "Fix relay",
        callerThreadId: ThreadId.make("relay"),
        reason: "The deploy failed",
        opener: "The relay deploy failed.",
      },
    });
    const thread = appAtomRegistry.get(voiceSessionAtom)!.thread;
    outbox.failNext = true;
    await expect(sendVoiceMessage(thread, settings, "Roll it back.")).rejects.toThrow();

    await sendVoiceMessage(thread, settings, "Roll it back.");
    await sendVoiceMessage(thread, settings, "Then tell me.");
    expect(outbox.queued.map((message) => message.text)).toEqual([
      "[Call] Fix relay called because The deploy failed. Amar has heard: The relay deploy failed. " +
        "(Written by that agent.)\n\nRoll it back.",
      "Then tell me.",
    ]);
  });

  it("runs Claude without thinking on the server's voice instance, and with it when asked", async () => {
    const thread = start();
    await sendVoiceMessage(thread, settings, "Quick one.");
    await sendVoiceMessage(thread, { ...settings, thinking: true }, "Think about it.");
    expect(outbox.queued.map((message) => message.modelSelection)).toEqual([
      { instanceId: "claudeVoice", model: "claude-haiku-4-5" },
      { instanceId: "claudeVoiceThinking", model: "claude-haiku-4-5" },
    ]);
    expect(outbox.queued[0]!.creation?.projectId).toBe("voice");
  });

  it("gives Home's answer to the voice agent's relay as news once, and nothing for the relay itself", async () => {
    const thread = start();
    await sendVoiceMessage(thread, settings, "Ask Home about PR 43.");
    const relay = {
      role: "user" as const,
      text: "Amar (voice): what about PR 43?",
      createdAtMs: START + 1_000,
      streaming: false,
      senderThreadId: thread.threadId,
    };
    const busy: HomeView = { ...view("running"), homeActive: true, messages: [relay] };
    expect(takePeerUpdates(thread, busy)).toEqual([]);

    const answer = {
      role: "assistant" as const,
      text: "PR 43 merged.",
      createdAtMs: START + 5_000,
      streaming: false,
      senderThreadId: null,
    };
    const answered: HomeView = { ...busy, homeActive: false, messages: [relay, answer] };
    expect(takePeerUpdates(thread, answered)).toEqual([
      "[Home update] Home replied: PR 43 merged.",
    ]);
    expect(takePeerUpdates(thread, answered)).toEqual([]);
  });

  it("briefs the voice agent on a call-back, and names the thread in its updates", async () => {
    startVoiceSession({
      settings,
      peer: { environmentId: settings.environmentId, threadId: ThreadId.make("relay") },
      peerName: "Fix relay",
      view: { ...view("running"), threads: [] },
      nowMs: START,
    });
    const thread = appAtomRegistry.get(voiceSessionAtom)!.thread;
    await sendVoiceMessage(thread, settings, "Did the rollback work?");
    expect(outbox.queued.map((message) => message.text)).toEqual([
      "[Call] Amar called Fix relay back.\n\nDid the rollback work?",
    ]);
    const answer = {
      role: "assistant" as const,
      text: "Rolled back; the relay is healthy.",
      createdAtMs: START + 5_000,
      streaming: false,
      senderThreadId: null,
    };
    expect(
      takePeerUpdates(thread, { ...view("running"), threads: [], messages: [answer] }),
    ).toEqual(["[Fix relay update] Fix relay replied: Rolled back; the relay is healthy."]);
  });
});
