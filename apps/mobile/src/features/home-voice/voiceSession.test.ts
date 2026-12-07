import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { QueuedThreadMessage } from "../../state/thread-outbox";
import type { HomeView } from "./homeView";

const outbox = vi.hoisted(() => ({
  queued: [] as QueuedThreadMessage[],
  failNext: false,
  ids: 0,
}));

const voiceServerConfig = Atom.make({
  settings: {
    providerInstances: {},
    projectSettingsOverrides: { voice: { providerInstances: { claudeVoice: { enabled: true } } } },
  },
  providers: [
    { instanceId: "claudeAgent", enabled: true },
    { instanceId: "claudeVoice", enabled: true },
  ],
});
vi.mock("../../state/server", () => ({
  serverEnvironment: { configValueAtom: () => voiceServerConfig },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${++outbox.ids}` }));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  createEnvironmentRpcCommand: () => ({}),
  createEnvironmentRpcSubscriptionAtomFamily: () => () => ({}),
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
  sendHomeNews,
  sendVoiceMessage,
  startVoiceSession,
  takeHomeUpdates,
  voiceSessionAtom,
} = await import("./voiceSession");

const settings = {
  environmentId: EnvironmentId.make("env"),
  projectId: ProjectId.make("voice"),
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-haiku-4-5" },
};
const home = { environmentId: settings.environmentId, threadId: ThreadId.make("home") };
const quiet: HomeView = { active: false, replies: [], alerts: [] };
const failed: HomeView = {
  ...quiet,
  alerts: [{ key: "failed:relay", kind: "failed", title: "Fix relay", completedAtMs: null }],
};

function start() {
  startVoiceSession(settings, home, quiet);
  return appAtomRegistry.get(voiceSessionAtom)!.thread;
}

beforeEach(() => {
  outbox.queued = [];
  endVoiceSession();
});

describe("a voice session", () => {
  it("opens silent, and Amar's first line creates the thread on the server's voice Claude", async () => {
    const thread = start();
    expect(outbox.queued).toEqual([]);

    await sendVoiceMessage(settings, thread, "What's Home up to?", "m1");
    await sendVoiceMessage(settings, thread, "And PR 43?", "m2");
    expect(outbox.queued.map((message) => [message.text, message.creation?.projectId])).toEqual([
      ["What's Home up to?", "voice"],
      ["And PR 43?", undefined],
    ]);
    expect(outbox.queued[0]).toMatchObject({
      threadId: thread.threadId,
      modelSelection: { instanceId: "claudeVoice", model: "claude-haiku-4-5" },
    });
  });

  it("lets the next line create the thread when the first could not be queued", async () => {
    const thread = start();
    outbox.failNext = true;
    await expect(sendVoiceMessage(settings, thread, "Hello?", "m1")).rejects.toThrow("disk full");
    await sendVoiceMessage(settings, thread, "Hello again.", "m2");
    expect(outbox.queued.map((message) => message.creation?.projectId)).toEqual(["voice"]);
  });

  it("holds Home's updates until his first line, then gives each once, queued behind the agent's turn", async () => {
    const thread = start();
    expect(takeHomeUpdates(failed)).toEqual([]);
    await sendVoiceMessage(settings, thread, "Hey.", "m1");
    expect(takeHomeUpdates(failed)).toEqual(['[Home update] "Fix relay" failed.']);
    expect(takeHomeUpdates(failed)).toEqual([]);

    await sendHomeNews(thread, "[Home update] Home replied: PR 43 merged.");
    expect(outbox.queued.at(-1)).toMatchObject({ dispatchMode: "queue" });
  });
});
