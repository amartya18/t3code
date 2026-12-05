import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

export class VoiceDiagnosticsTooLargeError extends Schema.TaggedError<VoiceDiagnosticsTooLargeError>()(
  "VoiceDiagnosticsTooLargeError",
  { bytes: Schema.Number, limitBytes: Schema.Number },
) {
  override get message(): string {
    return `Voice diagnostics upload of ${this.bytes} bytes is over the ${this.limitBytes}-byte limit.`;
  }
}

export class VoiceDiagnosticsStorageError extends Schema.TaggedError<VoiceDiagnosticsStorageError>()(
  "VoiceDiagnosticsStorageError",
  {
    operation: Schema.Literals(["write", "list", "sweep"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Voice diagnostics ${this.operation} failed.`;
  }
}

export interface VoiceCallDiagnostics {
  readonly threadId: string;
  readonly receivedAtMs: number;
  readonly bytes: number;
  readonly log: { readonly path: string; readonly bytes: number } | null;
  readonly audio: {
    readonly path: string;
    readonly bytes: number;
    readonly startedAtMs: number | null;
  } | null;
}

export interface VoiceDiagnosticsLimits {
  readonly retentionMs: number;
  readonly maxBytes: number;
}

export class VoiceDiagnostics extends Context.Service<
  VoiceDiagnostics,
  {
    readonly directory: string;
    readonly writeLog: (
      threadId: string,
      log: Uint8Array,
    ) => Effect.Effect<void, VoiceDiagnosticsTooLargeError | VoiceDiagnosticsStorageError>;
    readonly writeAudio: (
      threadId: string,
      startedAtMs: number,
      flac: Uint8Array,
    ) => Effect.Effect<void, VoiceDiagnosticsTooLargeError | VoiceDiagnosticsStorageError>;
    /** Newest first. */
    readonly list: Effect.Effect<ReadonlyArray<VoiceCallDiagnostics>, VoiceDiagnosticsStorageError>;
    /** Deletes calls past retention, then the oldest calls until the total fits the cap. */
    readonly sweep: Effect.Effect<void, VoiceDiagnosticsStorageError>;
  }
>()("t3/speech/VoiceDiagnostics") {}

const LOG_FILE = "log.txt";
const AUDIO_FILE = "audio.flac";
const AUDIO_SIDECAR = "audio.json";
const INCOMING = ".incoming";
const STALE_INCOMING_MS = 24 * 60 * 60 * 1000;
const RECORDING_SAMPLE_RATE = 16_000;

const AudioSidecar = Schema.fromJsonString(
  Schema.Struct({
    startedAtMs: Schema.Number,
    startedAt: Schema.String,
    sampleRate: Schema.Number,
  }),
);
const encodeAudioSidecar = Schema.encodeSync(AudioSidecar);
const decodeAudioSidecar = Schema.decodeUnknownOption(AudioSidecar);

export const make = Effect.fn("VoiceDiagnostics.make")(function* (
  directory: string,
  limits: VoiceDiagnosticsLimits,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Renames and deletes take turns so a sweep never deletes a call while an upload lands in it.
  const mutations = yield* Semaphore.make(1);
  const incoming = path.join(directory, INCOMING);

  const storageError =
    (operation: VoiceDiagnosticsStorageError["operation"]) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError((cause) => new VoiceDiagnosticsStorageError({ operation, cause })),
      );

  const fileInfo = (file: string) =>
    fileSystem.stat(file).pipe(
      Effect.map((info) => ({
        bytes: Number(info.size),
        mtimeMs: Option.match(info.mtime, { onNone: () => 0, onSome: (date) => date.getTime() }),
      })),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)),
    );

  const readCall = Effect.fnUntraced(function* (threadId: string) {
    const callDir = path.join(directory, threadId);
    const kind = yield* fileSystem.stat(callDir).pipe(
      Effect.map((info) => info.type),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)),
    );
    if (kind !== "Directory") return null;
    const log = yield* fileInfo(path.join(callDir, LOG_FILE));
    const audio = yield* fileInfo(path.join(callDir, AUDIO_FILE));
    if (log === null && audio === null) return null;
    const sidecar = yield* fileSystem.readFileString(path.join(callDir, AUDIO_SIDECAR)).pipe(
      Effect.map((raw) => Option.getOrNull(decodeAudioSidecar(raw))),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)),
    );
    return {
      threadId,
      receivedAtMs: Math.max(log?.mtimeMs ?? 0, audio?.mtimeMs ?? 0),
      bytes: (log?.bytes ?? 0) + (audio?.bytes ?? 0),
      log: log === null ? null : { path: path.join(callDir, LOG_FILE), bytes: log.bytes },
      audio:
        audio === null
          ? null
          : {
              path: path.join(callDir, AUDIO_FILE),
              bytes: audio.bytes,
              startedAtMs: sidecar?.startedAtMs ?? null,
            },
    } satisfies VoiceCallDiagnostics;
  });

  const listCalls = Effect.gen(function* () {
    if (!(yield* fileSystem.exists(directory))) return [];
    const calls: Array<VoiceCallDiagnostics> = [];
    for (const name of yield* fileSystem.readDirectory(directory)) {
      if (name.startsWith(".")) continue;
      const call = yield* readCall(name);
      if (call !== null) calls.push(call);
    }
    return calls.toSorted((left, right) => right.receivedAtMs - left.receivedAtMs);
  });

  const sweepLocked = Effect.fnUntraced(function* (keep: string | null) {
    const nowMs = yield* Clock.currentTimeMillis;
    let total = 0;
    let full = false;
    // Newest first: once a call does not fit, it and every older call go.
    for (const call of yield* listCalls) {
      const expired = nowMs - call.receivedAtMs > limits.retentionMs;
      full ||= call.threadId !== keep && total + call.bytes > limits.maxBytes;
      if (call.threadId !== keep && (expired || full)) {
        yield* fileSystem.remove(path.join(directory, call.threadId), {
          recursive: true,
          force: true,
        });
        continue;
      }
      total += call.bytes;
    }
    if (!(yield* fileSystem.exists(incoming))) return;
    for (const name of yield* fileSystem.readDirectory(incoming)) {
      const partial = yield* fileInfo(path.join(incoming, name));
      if (partial !== null && nowMs - partial.mtimeMs > STALE_INCOMING_MS) {
        yield* fileSystem.remove(path.join(incoming, name), { force: true });
      }
    }
  });

  const write = Effect.fnUntraced(function* (
    threadId: string,
    files: ReadonlyArray<{ readonly name: string; readonly data: Uint8Array }>,
  ) {
    const bytes = files.reduce((sum, file) => sum + file.data.byteLength, 0);
    if (bytes > limits.maxBytes) {
      return yield* new VoiceDiagnosticsTooLargeError({ bytes, limitBytes: limits.maxBytes });
    }
    yield* Effect.gen(function* () {
      yield* fileSystem.makeDirectory(incoming, { recursive: true });
      const staged: Array<{ readonly partial: string; readonly name: string }> = [];
      for (const file of files) {
        const partial = path.join(incoming, `${threadId}.${file.name}.${yield* Random.nextInt}`);
        yield* fileSystem.writeFile(partial, file.data);
        staged.push({ partial, name: file.name });
      }
      yield* mutations.withPermits(1)(
        Effect.gen(function* () {
          const callDir = path.join(directory, threadId);
          yield* fileSystem.makeDirectory(callDir, { recursive: true });
          for (const { partial, name } of staged) {
            yield* fileSystem.rename(partial, path.join(callDir, name));
          }
          // The upload is stored; a sweep failure only delays cleanup until the next one.
          yield* sweepLocked(threadId).pipe(
            Effect.catch((error) => Effect.logWarning("voice diagnostics sweep failed", error)),
          );
        }),
      );
    }).pipe(storageError("write"));
  });

  return VoiceDiagnostics.of({
    directory,
    writeLog: Effect.fn("VoiceDiagnostics.writeLog")(function* (threadId, log) {
      yield* write(threadId, [{ name: LOG_FILE, data: log }]);
    }),
    writeAudio: Effect.fn("VoiceDiagnostics.writeAudio")(function* (threadId, startedAtMs, flac) {
      const sidecar = encodeAudioSidecar({
        startedAtMs,
        startedAt: DateTime.formatIso(DateTime.makeUnsafe(startedAtMs)),
        sampleRate: RECORDING_SAMPLE_RATE,
      });
      yield* write(threadId, [
        { name: AUDIO_SIDECAR, data: new TextEncoder().encode(sidecar) },
        { name: AUDIO_FILE, data: flac },
      ]);
    }),
    list: listCalls.pipe(storageError("list"), Effect.withSpan("VoiceDiagnostics.list")),
    sweep: mutations
      .withPermits(1)(sweepLocked(null))
      .pipe(storageError("sweep"), Effect.withSpan("VoiceDiagnostics.sweep")),
  });
});

const DAY_MS = 24 * 60 * 60 * 1000;
const MIB = 1024 * 1024;

export const limitsConfig = Config.all({
  retentionMs: Config.Number("T3CODE_VOICE_DIAGNOSTICS_RETENTION_DAYS").pipe(
    Config.withDefault(30),
    Config.map((days) => days * DAY_MS),
  ),
  maxBytes: Config.Number("T3CODE_VOICE_DIAGNOSTICS_MAX_MB").pipe(
    Config.withDefault(2048),
    Config.map((mb) => mb * MIB),
  ),
});

export const directoryFor = (stateDir: string, path: Path.Path) =>
  path.join(stateDir, "voice-diagnostics");

export const layer = Layer.effect(
  VoiceDiagnostics,
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const diagnostics = yield* make(directoryFor(stateDir, path), yield* limitsConfig);
    yield* diagnostics.sweep.pipe(
      Effect.catch((error) => Effect.logWarning("voice diagnostics sweep failed", error)),
      Effect.repeat(Schedule.spaced("1 hour")),
      Effect.forkScoped,
    );
    return diagnostics;
  }),
);
