import { authorizeVoiceCallUpload } from "@t3tools/client-runtime/voice-input";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as Application from "expo-application";
import { requireOptionalNativeModule } from "expo";
import { Directory, File, Paths } from "expo-file-system";
import { AppState, Platform } from "react-native";

import type { VoiceEngine } from "../../../modules/t3-voice-mode";
import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSession } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import {
  saveVoiceSettings,
  storedVoiceSettingsLoaded,
  voiceDiagnosticsSettingsAtom,
  voiceModeSettingsAtom,
} from "./voiceSettings";

const FLUSH_MS = 2_000;
const REST_MS = [5_000, 30_000, 2 * 60 * 1_000, 10 * 60 * 1_000];
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000;

type CallFile = "log.txt" | "audio.flac";

// iOS runs a transfer started while the app is not active at its own discretion, even once it is.
type Upload =
  | { readonly state: "sending"; readonly transfer: AbortController; readonly active: boolean }
  | { readonly state: "resting"; readonly wake: () => void };

interface LiveCall {
  readonly log: File;
  readonly audio: File;
  lines: string;
  timer: ReturnType<typeof setTimeout> | undefined;
}

// The config built into the app; in development `Constants.expoConfig` is Metro's instead.
const embedded = requireOptionalNativeModule<{
  readonly manifest?: { readonly ios?: { readonly infoPlist?: { readonly T3GitCommit?: string } } };
}>("ExponentConstants")?.manifest;

let live: LiveCall | null = null;
const uploads = new Map<string, Upload>();
let triggers = 0;

// Caches, unlike Documents, stay out of device backups.
function outbox() {
  const directory = new Directory(Paths.cache, "voice-diagnostics");
  directory.create({ intermediates: true, idempotent: true });
  return directory;
}

const callFile = ({ environmentId, threadId }: ScopedThreadRef, file: CallFile) =>
  new File(outbox(), `${encodeURIComponent(environmentId)}~${threadId}~${file}`);

const deleteFile = (file: File) => {
  if (file.exists) file.delete();
};

export function voiceLog(line: string) {
  if (__DEV__) console.log(`[voice] ${line}`);
  const call = live;
  if (call === null) return;
  call.lines += `${new Date().toISOString()} ${line}\n`;
  call.timer ??= setTimeout(() => void flush(call), FLUSH_MS);
}

async function flush(call: LiveCall) {
  clearTimeout(call.timer);
  call.timer = undefined;
  const { lines } = call;
  call.lines = "";
  if (call.log.exists) await call.log.write(lines, { append: true });
}

export function openCallLog(thread: ScopedThreadRef): () => Promise<void> {
  if (!appAtomRegistry.get(voiceDiagnosticsSettingsAtom).diagnostics) return async () => {};
  const log = callFile(thread, "log.txt");
  if (!log.exists) log.create();
  const call: LiveCall = {
    log,
    audio: callFile(thread, "audio.flac"),
    lines: "",
    timer: undefined,
  };
  live = call;
  voiceLog(
    `${Platform.OS} ${Platform.Version}, app ${Application.nativeApplicationVersion} (${Application.nativeBuildVersion}) ${embedded?.ios?.infoPlist?.T3GitCommit ?? "unknown build"}`,
  );
  return async () => {
    await flush(call);
    if (live === call) live = null;
    await sendOutbox();
  };
}

export async function recordCall(engine: VoiceEngine) {
  const { audio } = appAtomRegistry.get(voiceDiagnosticsSettingsAtom);
  if (live === null || !audio) return;
  try {
    const startedAtMs = await engine.startRecording(live.audio.uri);
    voiceLog(`recording from ${new Date(startedAtMs).toISOString()}`);
  } catch (error) {
    voiceLog(`recording failed: ${String(error)}`);
  }
}

export async function setVoiceDiagnostics(patch: {
  readonly diagnostics?: boolean;
  readonly diagnosticsAudio?: boolean;
}) {
  await saveVoiceSettings(patch);
  const { diagnostics, audio } = appAtomRegistry.get(voiceDiagnosticsSettingsAtom);
  if (!audio && live !== null) deleteFile(live.audio);
  if (!diagnostics) live = null;
  await sendOutbox();
}

async function sendOutbox() {
  await storedVoiceSettingsLoaded;
  const { diagnostics, audio } = appAtomRegistry.get(voiceDiagnosticsSettingsAtom);
  triggers += 1;
  // All at once: iOS may suspend the app right after hang-up, and only transfers it already has go on.
  // By name: iOS lists the same file under /private/var that the app knows under /var.
  const inCall = [live?.log.name, live?.audio.name];
  const active = AppState.currentState === "active";
  for (const file of outbox().list()) {
    if (!(file instanceof File) || inCall.includes(file.name)) continue;
    const wanted =
      (diagnostics && file.name.endsWith("~log.txt")) ||
      (audio && file.name.endsWith("~audio.flac"));
    const ageMs = Date.now() - (file.info().modificationTime ?? 0);
    const current = uploads.get(file.name);
    if (!wanted || ageMs > MAX_AGE_MS || file.size === 0) {
      if (current?.state === "sending") current.transfer.abort();
      else current?.wake();
      deleteFile(file);
    } else if (current?.state === "sending") {
      if (active && !current.active) current.transfer.abort();
    } else if (current?.state === "resting") current.wake();
    else void upload(file);
  }
}

async function upload(file: File) {
  let rests = 0;
  let unauthorized = 0;
  try {
    while (file.exists) {
      const trigger = triggers;
      const outcome = await send(file);
      if (outcome === "done") {
        deleteFile(file);
        break;
      }
      unauthorized = outcome === "unauthorized" ? unauthorized + 1 : 0;
      if (unauthorized === 1 || trigger !== triggers) continue;
      await rest(file, REST_MS[Math.min(rests++, REST_MS.length - 1)]!);
    }
  } catch (error) {
    voiceLog(`upload failed: ${String(error)}`);
  }
  uploads.delete(file.name);
}

const rest = (file: File, ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(wake, ms);
    function wake() {
      clearTimeout(timer);
      resolve();
    }
    uploads.set(file.name, { state: "resting", wake });
  });

async function send(file: File): Promise<"done" | "unauthorized" | "refused" | "unreachable"> {
  const transfer = new AbortController();
  const { signal } = transfer;
  uploads.set(file.name, {
    state: "sending",
    transfer,
    active: AppState.currentState === "active",
  });
  const [environment = "", threadId = ""] = file.name.split("~");
  const environmentId = EnvironmentId.make(decodeURIComponent(environment));
  const prepared = Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );
  if (prepared === null) return "unreachable";
  try {
    const name = file.name.endsWith("~log.txt") ? "log.txt" : "audio.flac";
    const { url, headers } = await runSpeech(
      authorizeVoiceCallUpload(prepared, threadId, name),
      signal,
    );
    signal.throwIfAborted();
    const { status } = await file
      .createUploadTask(url, {
        sessionType: "background",
        signal,
        headers: { ...headers, "content-type": "application/octet-stream" },
      })
      .uploadAsync();
    if (status === 204) return "done";
    return status === 401 ? "unauthorized" : "refused";
  } catch (error) {
    voiceLog(`upload failed: ${String(error)}`);
    return "unreachable";
  }
}

const voiceServerSessionAtom = Atom.make((get) => {
  const environmentId = get(voiceModeSettingsAtom)?.environmentId;
  if (environmentId === undefined) return null;
  return { session: get(environmentCatalog.sessionGenerationAtom(environmentId)) };
}).pipe(Atom.withLabel("home-voice:server-session"));

export function watchVoiceOutbox(): () => void {
  void sendOutbox();
  const stop = appAtomRegistry.subscribe(voiceServerSessionAtom, () => void sendOutbox());
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") void sendOutbox();
  });
  return () => {
    stop();
    subscription.remove();
  };
}
