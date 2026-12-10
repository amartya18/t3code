import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { VoiceEngine } from "../../../modules/t3-voice-mode";

vi.stubGlobal("__DEV__", false);

const phone = vi.hoisted(() => ({
  files: new Map<string, string>(),
  ageMs: 0,
  answers: [{ status: 204 }] as Array<{ status: number; body?: string; held?: true } | "offline">,
  connected: true,
  appState: "active",
  onAppState: (_state: string) => {},
  deleteFails: false,
  release: () => {},
  signals: [] as Array<AbortSignal>,
  uploads: [] as Array<{ url: string; body: string | undefined; sessionType?: string }>,
}));

vi.mock("expo-file-system", () => {
  class File {
    constructor(
      readonly parent: unknown,
      readonly name: string,
    ) {}
    /** As on iOS, a listed file's URI differs from the one the app made. */
    get uri() {
      return this.parent === "listed" ? `/private/${this.name}` : this.name;
    }
    get exists() {
      return phone.files.has(this.name);
    }
    get size() {
      return phone.files.get(this.name)?.length ?? null;
    }
    info() {
      return { modificationTime: Date.now() - phone.ageMs };
    }
    create() {
      phone.files.set(this.name, "");
    }
    async write(text: string) {
      phone.files.set(this.name, `${phone.files.get(this.name) ?? ""}${text}`);
    }
    delete() {
      if (phone.deleteFails) throw new Error("busy");
      phone.files.delete(this.name);
    }
    createUploadTask(url: string, options: { sessionType?: string; signal: AbortSignal }) {
      const { sessionType, signal } = options;
      phone.signals.push(signal);
      phone.uploads.push({ url, body: phone.files.get(this.name), sessionType });
      const answer = phone.answers.length > 1 ? phone.answers.shift()! : phone.answers[0]!;
      return {
        uploadAsync: async () => {
          if (answer === "offline") throw new Error("no network");
          if (answer.held)
            await new Promise<void>((resolve, reject) => {
              phone.release = resolve;
              signal.addEventListener("abort", () => reject(new Error("AbortError")));
            });
          return { status: answer.status, body: answer.body ?? "" };
        },
      };
    }
  }
  class Directory {
    create() {}
    list() {
      return [...phone.files.keys()].map((name) => new File("listed", name));
    }
  }
  return { File, Directory, Paths: { cache: "cache" } };
});
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({
    manifest: { ios: { infoPlist: { T3GitCommit: "95b7f56528" } } },
  }),
}));
vi.mock("expo-application", () => ({ nativeApplicationVersion: "1", nativeBuildVersion: "7" }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios", Version: "26.0" },
  AppState: {
    get currentState() {
      return phone.appState;
    },
    addEventListener: (_: string, listener: (state: string) => void) => {
      phone.onAppState = listener;
      return { remove: () => {} };
    },
  },
}));
vi.mock("@t3tools/client-runtime/voice-input", () => ({
  authorizeVoiceCallUpload: (_prepared: unknown, threadId: string, file: string) =>
    Effect.succeed({ url: `${threadId}/${file}`, headers: {} }),
}));
vi.mock("../../state/session", () => ({
  environmentSession: {
    preparedConnectionValueAtom: () =>
      Atom.make(() => (phone.connected ? Option.some({}) : Option.none())),
  },
}));
vi.mock("../../connection/catalog", async () => {
  const { Atom } = await import("effect/reactivity");
  const session = Atom.make(0);
  return { environmentCatalog: { sessionGenerationAtom: () => session } };
});
vi.mock("../voice-input/voiceDestination", () => ({ runSpeech: Effect.runPromise }));
vi.mock("./voiceSettings", async () => {
  const { appAtomRegistry } = await import("../../state/atom-registry");
  const voiceDiagnosticsSettingsAtom = Atom.make({ diagnostics: true, audio: true });
  return {
    voiceDiagnosticsSettingsAtom,
    voiceModeSettingsAtom: Atom.make({ environmentId: "env" }),
    storedVoiceSettingsLoaded: Promise.resolve(),
    saveVoiceSettings: async (patch: { diagnostics?: boolean; diagnosticsAudio?: boolean }) => {
      const now = appAtomRegistry.get(voiceDiagnosticsSettingsAtom);
      const diagnostics = patch.diagnostics ?? now.diagnostics;
      const audio = diagnostics && (patch.diagnosticsAudio ?? now.audio);
      appAtomRegistry.set(voiceDiagnosticsSettingsAtom, { diagnostics, audio });
    },
  };
});

const { openCallLog, recordCall, setVoiceDiagnostics, voiceLog, watchVoiceOutbox } =
  await import("./voiceDiagnostics");
const { appAtomRegistry } = await import("../../state/atom-registry");
const { environmentCatalog } = await import("../../connection/catalog");

const thread = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("call-1") };
const engine = {
  startRecording: async (uri: string) => {
    phone.files.set(uri, "flac");
    return 0;
  },
} as Partial<VoiceEngine> as VoiceEngine;

const sessions = environmentCatalog.sessionGenerationAtom(
  thread.environmentId,
) as Atom.Writable<number>;
const MINUTE = 60_000;

async function releaseAfter(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  phone.release();
  await vi.advanceTimersByTimeAsync(0);
}

function connect(connected: boolean) {
  phone.connected = connected;
  if (connected) appAtomRegistry.set(sessions, appAtomRegistry.get(sessions) + 1);
}

let day = Date.parse("2026-12-07T12:00:00.000Z");
let stopWatching = () => {};
beforeEach(async () => {
  // A later day each time, past any rest the last test left.
  vi.useFakeTimers({ now: (day += 24 * 60 * MINUTE) });
  phone.files.clear();
  await setVoiceDiagnostics({ diagnostics: true, diagnosticsAudio: true });
  stopWatching = watchVoiceOutbox();
  await vi.advanceTimersByTimeAsync(0);
  const answers = [{ status: 204 }];
  const reset = {
    ageMs: 0,
    answers,
    connected: true,
    appState: "active",
    uploads: [],
    signals: [],
  };
  Object.assign(phone, reset);
});
afterEach(() => {
  stopWatching();
  vi.useRealTimers();
});

const sent = () => phone.uploads.map((upload) => upload.url);

it("sends a call's log and recording in the background after it ends, then deletes them", async () => {
  const close = openCallLog(thread);
  await recordCall(engine);
  voiceLog("heard him");
  await close();
  await vi.waitFor(() => expect(phone.files.size).toBe(0));
  expect(sent()).toEqual(["call-1/log.txt", "call-1/audio.flac"]);
  expect(phone.uploads[0]!.body).toMatch(
    /^\S+Z ios 26\.0, app 1 \(7\) 95b7f56528\n.*\n\S+Z heard him\n$/,
  );
  expect(phone.uploads[0]!.sessionType).toBe("background");
});

it("keeps what the server didn't take for the next try, up to 30 days", async () => {
  phone.answers = ["offline"];
  await openCallLog(thread)();
  await vi.waitFor(() => expect(sent()).toEqual(["call-1/log.txt"]));
  expect(phone.files.size).toBe(1);

  phone.ageMs = 31 * 24 * 60 * 60 * 1_000;
  await setVoiceDiagnostics({});
  expect(phone.files.size).toBe(0);
});

it("signs again when iOS held an upload until its signature expired", async () => {
  const held = { status: 401, held: true as const };
  phone.answers = [held, held, { status: 204 }];
  await openCallLog(thread)();
  await releaseAfter(20 * MINUTE);
  await releaseAfter(20 * MINUTE);
  expect(sent()).toHaveLength(3);
  expect(phone.files.size).toBe(0);
});

it("starts again, freshly signed, a transfer iOS held since a hang-up in the background", async () => {
  phone.appState = "background";
  phone.answers = [{ status: 204, held: true as const }, { status: 204 }];
  await openCallLog(thread)();
  await vi.advanceTimersByTimeAsync(20 * MINUTE);
  connect(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(sent()).toHaveLength(1);

  phone.appState = "active";
  phone.onAppState("active");
  await vi.advanceTimersByTimeAsync(0);
  expect(phone.signals[0]!.aborted).toBe(true);
  expect(sent()).toHaveLength(2);
  expect(phone.files.size).toBe(0);
});

it("sends what is waiting as soon as the server connects", async () => {
  phone.answers = [{ status: 401, held: true as const }, { status: 204 }];
  await openCallLog(thread)();
  await vi.advanceTimersByTimeAsync(MINUTE);
  connect(false);
  await releaseAfter(20 * MINUTE);
  expect(sent()).toHaveLength(1);

  connect(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(sent()).toHaveLength(2);
  expect(phone.files.size).toBe(0);
});

it("never sends a file twice at once, and tries again if the server connected during a failed try", async () => {
  phone.answers = [{ status: 503, held: true as const }, { status: 204 }];
  await openCallLog(thread)();
  connect(true);
  connect(true);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(sent()).toHaveLength(1);
  await releaseAfter(MINUTE);
  expect(sent()).toHaveLength(2);
  expect(phone.files.size).toBe(0);
});

it("rests 10 minutes after the server refuses a file twice", async () => {
  phone.answers = [{ status: 500 }];
  await openCallLog(thread)();
  for (let minute = 0; minute < 9; minute++) {
    connect(true);
    await vi.advanceTimersByTimeAsync(MINUTE);
  }
  expect(sent()).toHaveLength(2);
  expect(phone.files.size).toBe(1);

  phone.answers = [{ status: 204 }];
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  connect(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(phone.files.size).toBe(0);
});

it("rests after two slow refusals too, and a file it couldn't delete is tried again", async () => {
  const slow = { status: 500, held: true as const };
  phone.answers = [slow, slow, { status: 204 }];
  await openCallLog(thread)();
  await releaseAfter(6 * MINUTE);
  await releaseAfter(6 * MINUTE);
  expect(sent()).toHaveLength(2);

  phone.deleteFails = true;
  await vi.advanceTimersByTimeAsync(11 * MINUTE);
  connect(true);
  await vi.advanceTimersByTimeAsync(0);
  phone.deleteFails = false;
  connect(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(sent()).toHaveLength(4);
  expect(phone.files.size).toBe(0);
});

it("keeps a file even an older server refused as too large", async () => {
  phone.answers = [{ status: 400, body: '{"reason":"diagnostics_too_large"}' }];
  await openCallLog(thread)();
  await vi.advanceTimersByTimeAsync(0);
  expect(phone.files.size).toBe(1);

  phone.answers = [{ status: 204 }];
  await vi.advanceTimersByTimeAsync(11 * MINUTE);
  connect(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(phone.files.size).toBe(0);
});

it("deletes the live call's files when turned off, and sends nothing of it", async () => {
  const close = openCallLog(thread);
  await recordCall(engine);
  await setVoiceDiagnostics({ diagnostics: false });
  voiceLog("heard him");
  await close();
  expect(phone.files.size).toBe(0);
  expect(phone.uploads).toEqual([]);
});

it("leaves the live call's files alone when the app comes back mid-call", async () => {
  const close = openCallLog(thread);
  await recordCall(engine);
  await setVoiceDiagnostics({});
  expect(phone.files.size).toBe(2);
  expect(phone.uploads).toEqual([]);
  await close();
});

it("stops an upload under way when turned off, and deletes its file", async () => {
  phone.answers = [{ status: 204, held: true as const }];
  phone.files.set("env~call-2~audio.flac", "flac");
  await setVoiceDiagnostics({});
  await vi.waitFor(() => expect(sent()).toEqual(["call-2/audio.flac"]));
  phone.files.set("env~call-3~log.txt", "words");
  phone.files.set("left-by-an-old-build.flac", "flac");
  await setVoiceDiagnostics({ diagnosticsAudio: false });
  expect(phone.signals[0]!.aborted).toBe(true);
  await setVoiceDiagnostics({ diagnostics: false });
  expect(phone.files.size).toBe(0);
});

it("collects nothing while off", async () => {
  await setVoiceDiagnostics({ diagnostics: false });
  const close = openCallLog(thread);
  await recordCall(engine);
  await close();
  expect(phone.files.size).toBe(0);
});
