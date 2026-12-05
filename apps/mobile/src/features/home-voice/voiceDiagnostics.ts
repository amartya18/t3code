import {
  authorizeVoiceCallAudioUpload,
  authorizeVoiceCallLogUpload,
} from "@t3tools/client-runtime/voice-input";
import { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Application from "expo-application";
import { Directory, File, Paths } from "expo-file-system";
import { AppState, Platform } from "react-native";

import type { VoiceEngine } from "../../../modules/t3-voice-mode";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSession } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import {
  planDrain,
  retryDelayMs,
  uploadStatusVerdict,
  type OutboxCall,
  type PlannedCall,
  type Upload,
  type UploadVerdict,
} from "./voiceDiagnosticsPlan";
import { isVoiceEngineAvailable } from "./voiceEngine";
import { voiceSessionAtom, type VoiceSession } from "./voiceSession";
import {
  saveVoiceSettings,
  storedVoiceSettingsLoaded,
  voiceDiagnosticsSettingsAtom,
} from "./voiceSettings";

const FLUSH_MS = 2_000;
const FLUSH_LINES = 500;
const LOG_MAX_CHARS = 4 * 1024 * 1024;

const Sidecar = Schema.fromJsonString(
  Schema.Struct({
    environmentId: EnvironmentId,
    openedAtMs: Schema.Number,
    audioStartedAtMs: Schema.NullOr(Schema.Number),
  }),
);
const decodeSidecar = Schema.decodeUnknownOption(Sidecar);
const encodeSidecar = Schema.encodeSync(Sidecar);

interface OpenCall {
  readonly threadId: string;
  audio: boolean;
  readonly logFile: File;
  pending: Array<string>;
  chars: number;
  truncated: boolean;
  writes: Promise<void>;
  readonly timer: ReturnType<typeof setInterval>;
}

let open: OpenCall | null = null;
let closing: Promise<void> = Promise.resolve();
let lastSessionThreadId: string | null = null;
let callsStarted = 0;
const recording = new Set<string>();
const recorded = new Set<string>();

function outbox() {
  // Caches, unlike Documents, stay out of device backups.
  const directory = new Directory(Paths.cache, "voice-diagnostics");
  directory.create({ intermediates: true, idempotent: true });
  return directory;
}

const logFileOf = (threadId: string) => new File(outbox(), `${threadId}.log`);
const audioFileOf = (threadId: string) => new File(outbox(), `${threadId}.flac`);
const sidecarFileOf = (threadId: string) => new File(outbox(), `${threadId}.json`);

export function voiceLog(line: string) {
  if (__DEV__) console.log(line);
  const call = open;
  if (call === null || call.truncated) return;
  call.pending.push(`${new Date().toISOString()} ${line}`);
  if (call.pending.length >= FLUSH_LINES) flush(call);
}

function flush(call: OpenCall) {
  if (call.pending.length === 0) return;
  let text = `${call.pending.join("\n")}\n`;
  call.pending = [];
  if (call.chars + text.length > LOG_MAX_CHARS) {
    call.truncated = true;
    text = `${new Date().toISOString()} [voice] diagnostics log truncated at its size limit\n`;
  }
  call.chars += text.length;
  call.writes = call.writes.then(() => call.logFile.write(text, { append: true })).catch(() => {});
}

async function createSidecar(threadId: string, environmentId: EnvironmentId) {
  const file = sidecarFileOf(threadId);
  file.create({ overwrite: true });
  await file.write(
    encodeSidecar({ environmentId, openedAtMs: Date.now(), audioStartedAtMs: null }),
  );
}

async function recordAudioStart(threadId: string, audioStartedAtMs: number | null) {
  const file = sidecarFileOf(threadId);
  const current = file.exists ? Option.getOrNull(decodeSidecar(await file.text())) : null;
  if (current !== null) await file.write(encodeSidecar({ ...current, audioStartedAtMs }));
}

function openCall(session: VoiceSession) {
  const { diagnostics, audio } = appAtomRegistry.get(voiceDiagnosticsSettingsAtom);
  if (!diagnostics) return;
  const { threadId, environmentId } = session.thread;
  const logFile = logFileOf(threadId);
  if (!logFile.exists) logFile.create();
  const call: OpenCall = {
    threadId,
    audio,
    logFile,
    pending: [],
    chars: logFile.size ?? 0,
    truncated: false,
    writes: createSidecar(threadId, environmentId).catch(() => {}),
    timer: setInterval(() => flush(call), FLUSH_MS),
  };
  open = call;
  voiceLog(
    `[voice] diagnostics: ${Platform.OS} ${String(Platform.Version)}, app ${
      Application.nativeApplicationVersion ?? "?"
    } (${Application.nativeBuildVersion ?? "?"}${__DEV__ ? ", dev" : ""}), ${
      isVoiceEngineAvailable() ? "spoken" : "typed"
    }, audio ${audio ? "on" : "off"}`,
  );
}

function closeCall() {
  const call = open;
  if (call === null) return;
  voiceLog("[voice] diagnostics: call ended");
  open = null;
  clearInterval(call.timer);
  flush(call);
  closing = call.writes;
}

function forfeitAudio(call: OpenCall) {
  if (!call.audio) return;
  call.audio = false;
  call.writes = call.writes.then(() => recordAudioStart(call.threadId, null)).catch(() => {});
}

export function withDiagnosticsRecording(engine: VoiceEngine, threadId: string): VoiceEngine {
  const { startRecording } = engine;
  const call = open;
  if (startRecording === undefined || call?.threadId !== threadId || !call.audio) return engine;
  const audioFile = audioFileOf(threadId);

  const start = async () => {
    recording.add(threadId);
    try {
      const startedAtMs = await startRecording(audioFile.uri);
      call.writes = call.writes
        .then(() => (call.audio ? recordAudioStart(threadId, startedAtMs) : undefined))
        .catch(() => {});
    } catch (error) {
      recording.delete(threadId);
      voiceLog(`[voice] recording failed to start: ${String(error)}`);
      return engine.start();
    }
    try {
      await engine.start();
      if (recording.has(threadId)) {
        recorded.add(threadId);
        voiceLog("[voice] recording");
      } else if (audioFile.exists) audioFile.delete();
    } catch (error) {
      recording.delete(threadId);
      if (audioFile.exists) audioFile.delete();
      throw error;
    }
  };

  return {
    ...engine,
    start: () => (recorded.has(threadId) ? engine.start() : start()),
    stop: async () => {
      try {
        await engine.stop();
      } finally {
        if (recording.delete(threadId)) {
          if ((!recorded.has(threadId) || !call.audio) && audioFile.exists) audioFile.delete();
          voiceLog("[voice] recording stopped; the rest of the call is not recorded");
          requestDrain();
        }
      }
    },
  };
}

async function listOutbox(): Promise<Array<OutboxCall>> {
  const files = new Map<string, { log?: File; audio?: File; sidecar?: File }>();
  for (const entry of outbox().list()) {
    if (!(entry instanceof File)) continue;
    const dot = entry.name.lastIndexOf(".");
    const threadId = entry.name.slice(0, dot);
    const kind = { ".log": "log", ".flac": "audio", ".json": "sidecar" }[entry.name.slice(dot)];
    if (kind === undefined) {
      entry.delete();
      continue;
    }
    files.set(threadId, { ...files.get(threadId), [kind]: entry });
  }
  const calls = await Promise.all(
    [...files].map(async ([threadId, found]): Promise<OutboxCall> => {
      const sidecar =
        found.sidecar === undefined
          ? null
          : Option.getOrNull(decodeSidecar(await found.sidecar.text()));
      const outboxFile = (file: File | undefined) =>
        file === undefined ? null : { uri: file.uri, bytes: file.size ?? 0 };
      return {
        threadId,
        sidecarUri: found.sidecar?.uri ?? null,
        sidecar,
        log: outboxFile(found.log),
        audio: outboxFile(found.audio),
      };
    }),
  );
  return calls.sort(
    (left, right) => (left.sidecar?.openedAtMs ?? 0) - (right.sidecar?.openedAtMs ?? 0),
  );
}

async function upload(
  call: PlannedCall,
  item: Upload,
  signal: AbortSignal,
): Promise<UploadVerdict> {
  const prepared = Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(call.environmentId)),
  );
  if (prepared === null) return "retry";
  const authorized = await runSpeech(
    item.kind === "log"
      ? authorizeVoiceCallLogUpload(prepared, call.threadId)
      : authorizeVoiceCallAudioUpload(prepared, call.threadId, item.startedAtMs),
    signal,
  ).catch(() => null);
  if (authorized === null) return "retry";
  // A background URLSession keeps sending after iOS suspends the app at hang-up.
  return new File(item.uri)
    .createUploadTask(authorized.url, {
      sessionType: "background",
      headers: { ...authorized.headers, "content-type": "application/octet-stream" },
      signal,
    })
    .uploadAsync()
    .then(({ status }) => uploadStatusVerdict(status))
    .catch((): UploadVerdict => "retry");
}

const deleteFile = (uri: string) => {
  const file = new File(uri);
  if (file.exists) file.delete();
};

let drainController: AbortController | null = null;
let draining: Promise<void> | null = null;
let drainAgain = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAttempt = 0;

async function drainOnce(signal: AbortSignal): Promise<"done" | "retry" | "aborted"> {
  const callsBefore = callsStarted;
  await storedVoiceSettingsLoaded;
  await closing;
  if (signal.aborted) return "aborted";
  const legacy = new Directory(Paths.document, "voice-recordings");
  if (legacy.exists) legacy.delete();
  const calls = await listOutbox();
  if (signal.aborted || callsStarted !== callsBefore) return "aborted";
  const { diagnostics, audio } = appAtomRegistry.get(voiceDiagnosticsSettingsAtom);
  const plan = planDrain(calls, { nowMs: Date.now(), diagnostics, audio: diagnostics && audio });
  plan.drop.forEach(deleteFile);
  // Every transfer starts at once: iOS may suspend the app right after hang-up, and only
  // transfers already handed to it keep going.
  const sent = await Promise.all(
    plan.calls.map(async (call) => {
      const verdicts = await Promise.all(
        [call.log, call.audio].flatMap((item) =>
          item === null
            ? []
            : upload(call, item, signal).then((verdict) => {
                if (verdict !== "retry") deleteFile(item.uri);
                return verdict;
              }),
        ),
      );
      const done = verdicts.every((verdict) => verdict !== "retry");
      if (done) deleteFile(call.sidecarUri);
      return done;
    }),
  );
  if (signal.aborted) return "aborted";
  return sent.every(Boolean) ? "done" : "retry";
}

function drain() {
  if (draining !== null) {
    drainAgain = true;
    return;
  }
  // A recorder still closing means the call has just ended; its stop requests the drain.
  if (lastSessionThreadId !== null || recording.size > 0) return;
  const controller = new AbortController();
  drainController = controller;
  draining = drainOnce(controller.signal)
    .catch(() => "retry" as const)
    .then((outcome) => {
      if (outcome !== "retry" || controller.signal.aborted || drainAgain) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        retryAttempt += 1;
        drain();
      }, retryDelayMs(retryAttempt));
    })
    .finally(() => {
      draining = null;
      drainController = null;
      if (drainAgain) {
        drainAgain = false;
        drain();
      }
    });
}

function requestDrain() {
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
  retryAttempt = 0;
  drain();
}

function stopDrain() {
  drainAgain = false;
  drainController?.abort();
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
}

export async function setVoiceDiagnostics(patch: {
  readonly diagnostics?: boolean;
  readonly diagnosticsAudio?: boolean;
}) {
  await saveVoiceSettings(patch);
  if (patch.diagnostics === false || patch.diagnosticsAudio === false) {
    stopDrain();
    if (open !== null) forfeitAudio(open);
  }
  if (patch.diagnostics === false) {
    const call = open;
    if (call !== null) {
      open = null;
      clearInterval(call.timer);
      call.writes = call.writes
        .then(() => {
          deleteFile(sidecarFileOf(call.threadId).uri);
          deleteFile(call.logFile.uri);
        })
        .catch(() => {});
      closing = call.writes;
    }
  }
  requestDrain();
}

let started = false;

export function startVoiceDiagnostics() {
  if (started) return;
  started = true;
  appAtomRegistry.subscribe(voiceSessionAtom, (session) => {
    const threadId = session?.thread.threadId ?? null;
    if (threadId === lastSessionThreadId) return;
    lastSessionThreadId = threadId;
    closeCall();
    if (session === null) {
      requestDrain();
      return;
    }
    callsStarted += 1;
    openCall(session);
  });
  AppState.addEventListener("change", (state) => {
    if (state === "active") requestDrain();
  });
  void storedVoiceSettingsLoaded.then(requestDrain);
}
