import { authorizeVoiceCallUpload } from "@t3tools/client-runtime/voice-input";
import { EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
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
const SIGNED_FOR_MS = 5 * 60 * 1_000;
const REST_MS = 10 * 60 * 1_000;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000;

type CallFile = "log.txt" | "audio.flac";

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
const uploading = new Set<string>();
const restUntilMs = new Map<string, number>();
let triggers = 0;
let transfers = new AbortController();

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
  if (!audio) {
    transfers.abort();
    transfers = new AbortController();
    if (live !== null) deleteFile(live.audio);
  }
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
  for (const file of outbox().list()) {
    if (!(file instanceof File) || inCall.includes(file.name)) continue;
    const wanted =
      (diagnostics && file.name.endsWith("~log.txt")) ||
      (audio && file.name.endsWith("~audio.flac"));
    const ageMs = Date.now() - (file.info().modificationTime ?? 0);
    const resting = Date.now() < (restUntilMs.get(file.name) ?? 0);
    if (!wanted || ageMs > MAX_AGE_MS || file.size === 0) deleteFile(file);
    else if (!uploading.has(file.name) && !resting) void upload(file);
  }
}

async function upload(file: File) {
  uploading.add(file.name);
  try {
    for (let refusals = 0; file.exists;) {
      const trigger = triggers;
      const startedAtMs = Date.now();
      const outcome = await send(file);
      if (outcome === "done") return deleteFile(file);
      if (outcome === "unreachable") {
        if (trigger === triggers) return;
        continue;
      }
      // iOS can hold a transfer until its signature has expired, which says nothing about the next one.
      const held = outcome === "unauthorized" && Date.now() - startedAtMs > SIGNED_FOR_MS;
      refusals = held ? 0 : refusals + 1;
      if (refusals === 2) {
        restUntilMs.set(file.name, Date.now() + REST_MS);
        return;
      }
    }
  } catch (error) {
    voiceLog(`upload failed: ${String(error)}`);
  } finally {
    uploading.delete(file.name);
  }
}

async function send(file: File): Promise<"done" | "unauthorized" | "refused" | "unreachable"> {
  const { signal } = transfers;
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
    const { status, body } = await file
      .createUploadTask(url, {
        sessionType: "background",
        signal,
        headers: { ...headers, "content-type": "application/octet-stream" },
      })
      .uploadAsync();
    const tooLarge = status === 400 && body.includes("diagnostics_too_large");
    if (status === 204 || tooLarge) return "done";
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
