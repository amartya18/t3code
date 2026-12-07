import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import type { VoiceEngine } from "../../../modules/t3-voice-mode";

vi.stubGlobal("__DEV__", false);

const phone = vi.hoisted(() => ({
  files: new Map<string, string>(),
  ageMs: 0,
  status: 204,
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
      phone.files.delete(this.name);
    }
    createUploadTask(url: string, options: { sessionType?: string; signal: AbortSignal }) {
      const { sessionType, signal } = options;
      phone.signals.push(signal);
      phone.uploads.push({ url, body: phone.files.get(this.name), sessionType });
      return { uploadAsync: async () => ({ status: phone.status }) };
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
  AppState: { addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock("@t3tools/client-runtime/voice-input", () => ({
  authorizeVoiceCallUpload: (_prepared: unknown, threadId: string, file: string) =>
    Effect.succeed({ url: `${threadId}/${file}`, headers: {} }),
}));
vi.mock("../../state/session", () => ({
  environmentSession: { preparedConnectionValueAtom: () => Atom.make(Option.some({})) },
}));
vi.mock("../voice-input/voiceDestination", () => ({ runSpeech: Effect.runPromise }));
vi.mock("./voiceSettings", async () => {
  const { appAtomRegistry } = await import("../../state/atom-registry");
  const voiceDiagnosticsSettingsAtom = Atom.make({ diagnostics: true, audio: true });
  return {
    voiceDiagnosticsSettingsAtom,
    storedVoiceSettingsLoaded: Promise.resolve(),
    saveVoiceSettings: async (patch: { diagnostics?: boolean; diagnosticsAudio?: boolean }) => {
      const now = appAtomRegistry.get(voiceDiagnosticsSettingsAtom);
      const diagnostics = patch.diagnostics ?? now.diagnostics;
      const audio = diagnostics && (patch.diagnosticsAudio ?? now.audio);
      appAtomRegistry.set(voiceDiagnosticsSettingsAtom, { diagnostics, audio });
    },
  };
});

const { openCallLog, recordCall, setVoiceDiagnostics, voiceLog } =
  await import("./voiceDiagnostics");

const thread = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("call-1") };
const engine = {
  startRecording: async (uri: string) => {
    phone.files.set(uri, "flac");
    return 0;
  },
} as Partial<VoiceEngine> as VoiceEngine;

beforeEach(async () => {
  await setVoiceDiagnostics({ diagnostics: true, diagnosticsAudio: true });
  Object.assign(phone, { ageMs: 0, status: 204, uploads: [], signals: [] });
  phone.files.clear();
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
  phone.status = 502;
  await openCallLog(thread)();
  await vi.waitFor(() => expect(sent()).toEqual(["call-1/log.txt"]));
  expect(phone.files.size).toBe(1);

  phone.ageMs = 31 * 24 * 60 * 60 * 1_000;
  await setVoiceDiagnostics({});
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
  await openCallLog(thread)();
  phone.files.set("env~call-2~log.txt", "words");
  await setVoiceDiagnostics({});
  await vi.waitFor(() => expect(sent()).toContain("call-2/log.txt"));
  phone.files.set("env~call-3~audio.flac", "flac");
  phone.files.set("left-by-an-old-build.flac", "flac");
  await setVoiceDiagnostics({ diagnostics: false });
  expect(phone.signals.every((signal) => signal.aborted)).toBe(true);
  expect(phone.files.size).toBe(0);
});

it("collects nothing while off", async () => {
  await setVoiceDiagnostics({ diagnostics: false });
  const close = openCallLog(thread);
  await recordCall(engine);
  await close();
  expect(phone.files.size).toBe(0);
});
