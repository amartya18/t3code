import { authorizeVoiceCallUpload } from "@t3tools/client-runtime/voice-input";
import { EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Application from "expo-application";
import { Directory, File, Paths } from "expo-file-system";
import { AppState, Platform } from "react-native";

import type { VoiceEngine } from "../../../modules/t3-voice-mode";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSession } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import {
  saveVoiceSettings,
  storedVoiceSettingsLoaded,
  voiceDiagnosticsSettingsAtom,
} from "./voiceSettings";

const FLUSH_MS = 2_000;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000;

type CallFile = "log.txt" | "audio.flac";

interface LiveCall {
  readonly log: File;
  readonly audio: File;
  lines: string;
  timer: ReturnType<typeof setTimeout> | undefined;
}

let live: LiveCall | null = null;
const uploading = new Set<string>();

// Caches, unlike Documents, stay out of device backups.
function outbox() {
  const directory = new Directory(Paths.cache, "voice-outbox");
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
    `${Platform.OS} ${Platform.Version}, app ${Application.nativeApplicationVersion} (${Application.nativeBuildVersion})`,
  );
  return async () => {
    await flush(call);
    if (live === call) live = null;
    await sendOutbox();
  };
}

export async function recordCall(engine: VoiceEngine) {
  const { audio } = appAtomRegistry.get(voiceDiagnosticsSettingsAtom);
  if (live === null || !audio || live.audio.exists) return;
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
  if (live !== null && !audio) deleteFile(live.audio);
  if (!diagnostics) live = null;
  await sendOutbox();
}

async function sendOutbox() {
  await storedVoiceSettingsLoaded;
  const { diagnostics, audio } = appAtomRegistry.get(voiceDiagnosticsSettingsAtom);
  // All at once: iOS may suspend the app right after hang-up, and only transfers it already has go on.
  const busy = [live?.log.uri, live?.audio.uri, ...uploading];
  for (const file of outbox().list()) {
    if (!(file instanceof File) || busy.includes(file.uri)) continue;
    const wanted = file.name.endsWith("~log.txt") ? diagnostics : audio;
    const ageMs = Date.now() - (file.info().modificationTime ?? 0);
    if (wanted && ageMs < MAX_AGE_MS && file.size !== 0) void upload(file);
    else deleteFile(file);
  }
}

async function upload(file: File) {
  const [environment = "", threadId = ""] = file.name.split("~");
  const environmentId = EnvironmentId.make(decodeURIComponent(environment));
  const prepared = Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );
  if (prepared === null) return;
  uploading.add(file.uri);
  try {
    const name = file.name.endsWith("~log.txt") ? "log.txt" : "audio.flac";
    const { url, headers } = await runSpeech(authorizeVoiceCallUpload(prepared, threadId, name));
    const { status } = await file
      .createUploadTask(url, {
        sessionType: "background",
        headers: { ...headers, "content-type": "application/octet-stream" },
      })
      .uploadAsync();
    if (status === 204 || status === 400) deleteFile(file);
  } catch (error) {
    voiceLog(`upload failed: ${String(error)}`);
  } finally {
    uploading.delete(file.uri);
  }
}

export function watchVoiceOutbox(): () => void {
  void sendOutbox();
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") void sendOutbox();
  });
  return () => subscription.remove();
}
