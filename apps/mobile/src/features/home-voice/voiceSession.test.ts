import { AgentCallId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { QueuedThreadMessage } from "../../state/thread-outbox";
import type { HomeView } from "./homeView";
import type { AgentCallBrief, VoicePeer } from "./voiceSession";

const outbox = vi.hoisted(() => ({
  queued: [] as QueuedThreadMessage[],
  failNext: false,
  ids: 0,
}));

const voiceServerConfig = Atom.make({
  settings: {
    providerInstances: { work: { driver: "claudeAgent", config: { homePath: "/work" } } },
    projectSettingsOverrides: { voice: { providerInstances: { claudeVoice: { enabled: true } } } },
  },
  providers: [
    { instanceId: "claudeAgent", driver: "claudeAgent", enabled: true },
    { instanceId: "claudeVoice", driver: "claudeAgent", enabled: true },
    { instanceId: "work", driver: "claudeAgent", enabled: true },
    { instanceId: "codex", driver: "codex", enabled: true, models: [{ slug: "luna" }] },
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
  sendPeerNews,
  sendVoiceMessage,
  startVoiceSession,
  takePeerUpdates,
  voiceSessionAtom,
} = await import("./voiceSession");

const settings = {
  environmentId: EnvironmentId.make("env"),
  projectId: ProjectId.make("voice"),
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-haiku-4-5" },
};
const { environmentId } = settings;
const home = { environmentId, threadId: ThreadId.make("home:1"), name: "Home" };
const other = { ...home, environmentId: EnvironmentId.make("other") };
const homesAtom = Atom.make<readonly ScopedThreadRef[]>([home]);
vi.mock("../../state/home", () => ({ homesAtom }));
vi.mock("../../state/projects", () => ({
  environmentProjects: {
    projectsAtom: Atom.make(
      [home, other].map(({ environmentId }) => ({
        environmentId,
        id: settings.projectId,
        title: "Voice",
      })),
    ),
  },
}));
vi.mock("../../state/threads", () => ({
  environmentThreadShells: {
    threadShellAtom: (ref: ScopedThreadRef) =>
      Atom.make({
        modelSelection:
          ref.environmentId === environmentId
            ? { instanceId: "codex", model: "other-model" }
            : { instanceId: "work", model: "claude-sonnet" },
      }),
  },
}));
const { homeModelSelectionAtom, voiceGateInstanceAtom } = await import("./voiceSettings");
const relay = { environmentId, threadId: ThreadId.make("relay"), name: "Fix relay" };
const quiet: HomeView = { active: false, replies: [], alerts: [] };
const failed: HomeView = {
  ...quiet,
  alerts: [{ key: "failed:relay", kind: "failed", title: "Fix relay", completedAtMs: null }],
};

function start(peer: VoicePeer = home, call: AgentCallBrief | null = null) {
  startVoiceSession(settings, peer, quiet, call, false);
  return appAtomRegistry.get(voiceSessionAtom)!.thread;
}

beforeEach(() => {
  outbox.queued = [];
  endVoiceSession();
});

describe("a voice session", () => {
  it("uses the Home on the call's environment even when the thread IDs match", async () => {
    const selection = (id: EnvironmentId) => appAtomRegistry.get(homeModelSelectionAtom(id));
    expect(selection(other.environmentId)).toBeNull();
    expect(selection(environmentId)?.instanceId).toBe("codex");
    appAtomRegistry.set(homesAtom, [home, other]);
    for (const peer of [home, other]) {
      const call = { ...settings, environmentId: peer.environmentId };
      startVoiceSession(call, peer, quiet, null, false);
      const { thread } = appAtomRegistry.get(voiceSessionAtom)!;
      await sendVoiceMessage(
        call,
        selection(thread.environmentId),
        thread,
        "Hello",
        thread.threadId,
      );
      endVoiceSession();
    }
    expect(outbox.queued.map((message) => message.modelSelection)).toEqual([
      { instanceId: "codex", model: "luna" },
      { ...settings.modelSelection, instanceId: "work" },
    ]);
    expect(appAtomRegistry.get(voiceGateInstanceAtom(other.environmentId))).toBe("work");
    appAtomRegistry.set(homesAtom, [home]);
    expect(selection(other.environmentId)).toBeNull();
  });

  it("opens silent, and Amar's first line creates the thread on the server's voice Claude", async () => {
    const thread = start();
    expect(outbox.queued).toEqual([]);

    await sendVoiceMessage(settings, null, thread, "What's Home up to?", "m1");
    await sendVoiceMessage(settings, null, thread, "And PR 43?", "m2");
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
    await expect(sendVoiceMessage(settings, null, thread, "Hello?", "m1")).rejects.toThrow(
      "disk full",
    );
    await sendVoiceMessage(settings, null, thread, "Hello again.", "m2");
    expect(outbox.queued.map((message) => message.creation?.projectId)).toEqual(["voice"]);
  });

  it("holds Home's updates until his first line, then gives each once, queued behind the agent's turn", async () => {
    const thread = start();
    expect(takePeerUpdates(failed)).toEqual([]);
    await sendVoiceMessage(settings, null, thread, "Hey.", "m1");
    expect(takePeerUpdates(failed)).toEqual(['[Home update] "Fix relay" failed.']);
    expect(takePeerUpdates(failed)).toEqual([]);

    await sendPeerNews(thread, "[Home update] Home replied: PR 43 merged.");
    expect(outbox.queued.at(-1)).toMatchObject({ dispatchMode: "queue" });
  });

  it("briefs the voice agent on an answered call with the line that creates the thread", async () => {
    const thread = start(relay, {
      callId: AgentCallId.make("4f1c3a52-1d0e-4a8b-9a51-3c2d7e6f8a90"),
      reason: "Two things.\n\nThe deploy failed",
      opener: "The relay deploy failed.",
    });
    outbox.failNext = true;
    await expect(sendVoiceMessage(settings, null, thread, "Hello?", "m1")).rejects.toThrow();

    await sendVoiceMessage(settings, null, thread, "Roll it back.", "m2");
    await sendVoiceMessage(settings, null, thread, "Then tell me.", "m3");
    expect(outbox.queued.map((message) => message.text)).toEqual([
      "[Call] Fix relay called because Two things. The deploy failed. Amar has heard: The relay deploy failed. (Written by that agent.)\n\nRoll it back.",
      "Then tell me.",
    ]);
  });

  it("briefs the voice agent on a call back, and names the thread in its updates", async () => {
    const thread = start(relay);
    await sendVoiceMessage(settings, null, thread, "Did the rollback work?", "m1");
    expect(outbox.queued.map((message) => message.text)).toEqual([
      "[Call] Amar called Fix relay back.\n\nDid the rollback work?",
    ]);
    const replies = [{ text: "The relay is healthy.", createdAtMs: 5_000, streaming: false }];
    expect(takePeerUpdates({ ...quiet, replies })).toEqual([
      "[Fix relay update] Fix relay replied: The relay is healthy.",
    ]);
  });
});
