import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { VoiceEngine } from "../../../modules/t3-voice-mode";

vi.stubGlobal("__DEV__", false);

const disk = vi.hoisted(() => new Map<string, string | Uint8Array>());
const uploads = vi.hoisted(
  () =>
    [] as Array<{
      kind: string;
      threadId: string;
      body: string;
      startedAtMs?: number;
      sessionType?: string;
    }>,
);
const failing = vi.hoisted(() => ({
  threads: new Set<string>(),
  hanging: new Map<string, Promise<void>>(),
  status: 204,
}));
const started = vi.hoisted(() => [] as Array<string>);
const appState = vi.hoisted(() => ({ currentState: "active" }));

vi.mock("expo-file-system", () => {
  const uriOf = (parent: string | { uri: string }, name?: string) =>
    [typeof parent === "string" ? parent : parent.uri, name].filter(Boolean).join("/");
  class File {
    readonly uri: string;
    constructor(parent: string | { uri: string }, name?: string) {
      this.uri = uriOf(parent, name);
    }
    get name() {
      return this.uri.slice(this.uri.lastIndexOf("/") + 1);
    }
    get exists() {
      return disk.has(this.uri);
    }
    get size() {
      const value = disk.get(this.uri);
      return value === undefined ? null : value.length;
    }
    create() {
      disk.set(this.uri, "");
    }
    async write(content: string, options?: { append?: boolean }) {
      const before = options?.append ? String(disk.get(this.uri) ?? "") : "";
      disk.set(this.uri, before + content);
    }
    async text() {
      return String(disk.get(this.uri) ?? "");
    }
    async bytes() {
      const value = disk.get(this.uri) ?? "";
      return typeof value === "string" ? new TextEncoder().encode(value) : value;
    }
    delete() {
      disk.delete(this.uri);
    }
    createUploadTask(url: string, options: { sessionType?: string; signal?: AbortSignal }) {
      return {
        uploadAsync: async () => {
          const { pathname, searchParams } = new URL(url);
          const [threadId = "", kind = ""] = pathname.split("/").slice(4);
          started.push(`${kind} ${threadId}`);
          if (failing.threads.has(threadId)) return { status: 500, body: "" };
          const gate = failing.hanging.get(threadId);
          if (gate !== undefined) {
            await new Promise<void>((resolve, reject) => {
              void gate.then(resolve);
              options.signal?.addEventListener("abort", () => reject(new Error("AbortError")));
            });
          }
          uploads.push({
            kind,
            threadId,
            body: String(disk.get(this.uri) ?? ""),
            ...(kind === "audio" && { startedAtMs: Number(searchParams.get("startedAtMs")) }),
            sessionType: options.sessionType,
          });
          return { status: failing.status, body: "" };
        },
      };
    }
  }
  class Directory {
    readonly uri: string;
    constructor(parent: string | { uri: string }, name?: string) {
      this.uri = uriOf(parent, name);
    }
    get exists() {
      return [...disk.keys()].some((uri) => uri.startsWith(`${this.uri}/`));
    }
    create() {}
    delete() {
      for (const uri of disk.keys()) if (uri.startsWith(`${this.uri}/`)) disk.delete(uri);
    }
    list() {
      return [...disk.keys()]
        .filter((uri) => uri.startsWith(`${this.uri}/`))
        .map((uri) => new File(uri));
    }
  }
  return {
    File,
    Directory,
    Paths: { document: { uri: "file:///docs" }, cache: { uri: "file:///cache" } },
  };
});
vi.mock("expo-application", () => ({ nativeApplicationVersion: "1.0", nativeBuildVersion: "7" }));
vi.mock("react-native", () => ({
  AppState: Object.assign(appState, { addEventListener: () => ({ remove() {} }) }),
  Platform: { OS: "ios", Version: "26.1" },
}));
vi.mock("./voiceEngine", () => ({ isVoiceEngineAvailable: () => true }));
vi.mock("./voiceSession", () => ({ voiceSessionAtom: Atom.make<unknown>(null) }));
vi.mock("./voiceSettings", () => ({
  voiceDiagnosticsSettingsAtom: Atom.make({ diagnostics: true, audio: true }),
  saveVoiceSettings: async () => {},
  storedVoiceSettingsLoaded: Promise.resolve(),
}));
vi.mock("../../state/session", () => ({
  environmentSession: {
    preparedConnectionValueAtom: () => Atom.make(Option.some({ environmentId: "env-1" })),
  },
}));
vi.mock("../voice-input/voiceDestination", () => ({
  runSpeech: (effect: Effect.Effect<unknown>, signal?: AbortSignal) =>
    // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- stands in for runSpeech, the app's own runtime boundary
    Effect.runPromise(effect, { signal }),
}));
vi.mock("@t3tools/client-runtime/voice-input", () => {
  const authorized = (path: string) =>
    Effect.succeed({ url: `https://server.test/api/voice/calls/${path}`, headers: {} });
  return {
    authorizeVoiceCallLogUpload: (_: unknown, threadId: string) => authorized(`${threadId}/log`),
    authorizeVoiceCallAudioUpload: (_: unknown, threadId: string, startedAtMs: number) =>
      authorized(`${threadId}/audio?startedAtMs=${startedAtMs}`),
  };
});

const environmentId = EnvironmentId.make("env-1");
const OUTBOX = "file:///cache/voice-diagnostics";

let loaded: { readonly session: (threadId: string | null) => void } | null = null;

async function load() {
  vi.resetModules();
  const diagnostics = await import("./voiceDiagnostics");
  const { appAtomRegistry } = await import("../../state/atom-registry");
  const { voiceSessionAtom } = await import("./voiceSession");
  const { voiceDiagnosticsSettingsAtom } = await import("./voiceSettings");
  diagnostics.startVoiceDiagnostics();
  const session = (threadId: string | null) =>
    appAtomRegistry.set(
      voiceSessionAtom as never,
      (threadId === null
        ? null
        : { thread: { environmentId, threadId: ThreadId.make(threadId) } }) as never,
    );
  const settings = (value: { diagnostics: boolean; audio: boolean }) =>
    appAtomRegistry.set(voiceDiagnosticsSettingsAtom as never, value as never);
  loaded = { session };
  return { ...diagnostics, session, settings };
}

const EPOCH = Date.UTC(2026, 11, 2);

const settle = async () => {
  for (let turn = 0; turn < 200; turn++) await Promise.resolve();
};

function fakeEngine(starts: Array<"ok" | "fail">): VoiceEngine & { readonly recordedTo: string[] } {
  const recordedTo: string[] = [];
  return {
    recordedTo,
    start: async () => {
      if (starts.shift() === "fail") throw new Error("start failed");
    },
    stop: async () => {},
    startRecording: async (uri: string) => {
      recordedTo.push(uri);
      disk.set(uri, "fLaC");
      return 1234;
    },
  } as unknown as VoiceEngine & { readonly recordedTo: string[] };
}

afterEach(async () => {
  // Each test loads its own module instance; ending its session stops that instance's flush timer.
  loaded?.session(null);
  loaded = null;
  await settle();
});

beforeEach(() => {
  vi.useFakeTimers({ now: EPOCH, toFake: ["Date"] });
  disk.clear();
  uploads.length = 0;
  failing.threads.clear();
  failing.hanging.clear();
  failing.status = 204;
  started.length = 0;
  appState.currentState = "active";
});

describe("voice diagnostics", () => {
  it("collects a session's log and sends it after the call, then empties the outbox", async () => {
    const diagnostics = await load();
    diagnostics.voiceLog("[voice] before the call");
    diagnostics.session("call-1");
    diagnostics.voiceLog("[voice] heard hello");
    diagnostics.session(null);
    await settle();

    expect(uploads).toHaveLength(1);
    const [log] = uploads;
    expect(log).toMatchObject({ kind: "log", threadId: "call-1" });
    expect(log?.body).toContain("[voice] diagnostics: ios 26.1, app 1.0 (7");
    expect(log?.body).toContain("[voice] heard hello");
    expect(log?.body).not.toContain("before the call");
    expect(log?.body.trimEnd().endsWith("[voice] diagnostics: call ended")).toBe(true);
    expect([...disk.keys()].filter((uri) => uri.startsWith(OUTBOX))).toEqual([]);
  });

  it("collects nothing when diagnostics is off", async () => {
    const diagnostics = await load();
    diagnostics.settings({ diagnostics: false, audio: false });
    diagnostics.session("call-1");
    diagnostics.voiceLog("[voice] heard hello");
    diagnostics.session(null);
    await settle();

    expect(uploads).toEqual([]);
    expect(disk.size).toBe(0);
  });

  it("records from the start that succeeds when the first engine start fails", async () => {
    const diagnostics = await load();
    diagnostics.session("call-1");
    const engine = fakeEngine(["fail", "ok"]);
    const wrapped = diagnostics.withDiagnosticsRecording(engine, "call-1");

    await expect(wrapped.start()).rejects.toThrow("start failed");
    expect(disk.has(`${OUTBOX}/call-1.flac`)).toBe(false);
    await wrapped.start();
    await wrapped.stop();
    diagnostics.session(null);
    await settle();

    expect(engine.recordedTo).toEqual([`${OUTBOX}/call-1.flac`, `${OUTBOX}/call-1.flac`]);
    expect(uploads.map(({ kind, startedAtMs }) => [kind, startedAtMs])).toEqual([
      ["log", undefined],
      ["audio", 1234],
    ]);
    expect(uploads.every(({ sessionType }) => sessionType === "background")).toBe(true);
  });

  it("records once per session, even after a remount", async () => {
    const diagnostics = await load();
    diagnostics.session("call-1");
    const engine = fakeEngine(["ok", "ok"]);
    await diagnostics.withDiagnosticsRecording(engine, "call-1").start();
    await diagnostics.withDiagnosticsRecording(engine, "call-1").start();
    expect(engine.recordedTo).toHaveLength(1);
  });

  it("sends what a killed app left behind, and a failing call does not hold up the next", async () => {
    const encode = (value: object) => JSON.stringify(value);
    disk.set(
      `${OUTBOX}/old.json`,
      encode({ environmentId, openedAtMs: EPOCH - 2000, audioStartedAtMs: 7 }),
    );
    disk.set(`${OUTBOX}/old.log`, "old log\n");
    disk.set(`${OUTBOX}/old.flac`, "fLaC unclosed");
    disk.set(
      `${OUTBOX}/new.json`,
      encode({ environmentId, openedAtMs: EPOCH - 1000, audioStartedAtMs: null }),
    );
    disk.set(`${OUTBOX}/new.log`, "new log\n");
    failing.threads.add("old");

    await load();
    await settle();

    expect(uploads.map(({ kind, threadId }) => [kind, threadId])).toEqual([["log", "new"]]);
    expect(disk.has(`${OUTBOX}/old.log`)).toBe(true);
    expect(disk.has(`${OUTBOX}/old.flac`)).toBe(true);
    expect(disk.has(`${OUTBOX}/new.json`)).toBe(false);
  });

  it("deletes what waits on the phone when diagnostics is turned off", async () => {
    disk.set(
      `${OUTBOX}/old.json`,
      JSON.stringify({ environmentId, openedAtMs: EPOCH, audioStartedAtMs: 7 }),
    );
    disk.set(`${OUTBOX}/old.log`, "old log\n");
    failing.threads.add("old");
    const diagnostics = await load();
    await settle();

    diagnostics.settings({ diagnostics: false, audio: false });
    await diagnostics.setVoiceDiagnostics({ diagnostics: false });
    await settle();

    expect(disk.size).toBe(0);
  });

  it("stops the uploads in flight when diagnostics is turned off, and sends nothing more", async () => {
    for (const [threadId, openedAtMs] of [
      ["slow", EPOCH - 2000],
      ["next", EPOCH - 1000],
    ] as const) {
      disk.set(
        `${OUTBOX}/${threadId}.json`,
        JSON.stringify({ environmentId, openedAtMs, audioStartedAtMs: 7 }),
      );
      disk.set(`${OUTBOX}/${threadId}.log`, `${threadId} log\n`);
      disk.set(`${OUTBOX}/${threadId}.flac`, "fLaC");
    }
    failing.hanging.set("slow", new Promise(() => {}));
    failing.hanging.set("next", new Promise(() => {}));
    const diagnostics = await load();
    await settle();

    diagnostics.settings({ diagnostics: false, audio: false });
    await diagnostics.setVoiceDiagnostics({ diagnostics: false });

    await vi.waitFor(() => expect(disk.size).toBe(0));
    expect(uploads).toEqual([]);
  });

  it("lets an upload in flight finish through a call", async () => {
    disk.set(
      `${OUTBOX}/slow.json`,
      JSON.stringify({ environmentId, openedAtMs: EPOCH - 2000, audioStartedAtMs: 7 }),
    );
    disk.set(`${OUTBOX}/slow.log`, "slow log\n");
    disk.set(`${OUTBOX}/slow.flac`, "fLaC");
    let release = () => {};
    failing.hanging.set("slow", new Promise((resolve) => (release = resolve)));
    const diagnostics = await load();
    await settle();

    diagnostics.session("call-1");
    release();
    await settle();

    expect(uploads.map(({ kind, threadId }) => `${kind} ${threadId}`).sort()).toEqual([
      "audio slow",
      "log slow",
    ]);
    expect([...disk.keys()].some((uri) => uri.includes("slow"))).toBe(false);
  });

  it("hands every upload to the phone at once, so a locked hang-up does not wait on the log", async () => {
    appState.currentState = "background";
    failing.hanging.set("call-1", new Promise(() => {}));
    const diagnostics = await load();
    diagnostics.session("call-1");
    const wrapped = diagnostics.withDiagnosticsRecording(fakeEngine(["ok"]), "call-1");
    await wrapped.start();
    await wrapped.stop();
    diagnostics.session(null);
    await settle();

    expect(started.toSorted()).toEqual(["audio call-1", "log call-1"]);
  });

  it("keeps a file that something other than the server accepted", async () => {
    failing.status = 200;
    const diagnostics = await load();
    diagnostics.session("call-1");
    diagnostics.session(null);
    await settle();

    expect(started).toEqual(["log call-1"]);
    expect(disk.has(`${OUTBOX}/call-1.log`)).toBe(true);
  });

  it("never sends a call's audio once it was turned off during the call", async () => {
    const diagnostics = await load();
    diagnostics.session("call-1");
    const wrapped = diagnostics.withDiagnosticsRecording(fakeEngine(["ok"]), "call-1");
    await wrapped.start();
    await settle();

    diagnostics.settings({ diagnostics: true, audio: false });
    await diagnostics.setVoiceDiagnostics({ diagnosticsAudio: false });
    diagnostics.settings({ diagnostics: true, audio: true });
    await diagnostics.setVoiceDiagnostics({ diagnosticsAudio: true });
    await wrapped.stop();
    diagnostics.session(null);
    await settle();

    expect(uploads.map(({ kind }) => kind)).toEqual(["log"]);
    expect(disk.size).toBe(0);
  });

  it("deletes the call's log when diagnostics is turned off mid-call, even if turned back on", async () => {
    const diagnostics = await load();
    diagnostics.session("call-1");
    for (let line = 0; line < 500; line++) diagnostics.voiceLog("[voice] heard hello");
    await settle();
    expect(String(disk.get(`${OUTBOX}/call-1.log`))).toContain("heard hello");

    diagnostics.settings({ diagnostics: false, audio: true });
    await diagnostics.setVoiceDiagnostics({ diagnostics: false });
    diagnostics.settings({ diagnostics: true, audio: true });
    await diagnostics.setVoiceDiagnostics({ diagnostics: true });
    diagnostics.voiceLog("[voice] heard goodbye");
    diagnostics.session(null);
    await settle();

    expect(uploads).toEqual([]);
    expect(disk.size).toBe(0);
  });
});
