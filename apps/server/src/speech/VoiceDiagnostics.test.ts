import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { expect } from "vite-plus/test";

import * as VoiceDiagnostics from "./VoiceDiagnostics.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const bytes = (size: number) => new Uint8Array(size).fill(7);

const store = (limits: Partial<VoiceDiagnostics.VoiceDiagnosticsLimits> = {}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-voice-diag-" });
    const diagnostics = yield* VoiceDiagnostics.make(directory, {
      retentionMs: 30 * DAY_MS,
      maxBytes: 1024 * 1024,
      ...limits,
    });
    const age = (threadId: string, days: number) =>
      Effect.gen(function* () {
        const at = DateTime.toDateUtc(
          DateTime.makeUnsafe((yield* Clock.currentTimeMillis) - days * DAY_MS),
        );
        for (const name of yield* fileSystem.readDirectory(`${directory}/${threadId}`)) {
          yield* fileSystem.utimes(`${directory}/${threadId}/${name}`, at, at);
        }
      });
    return { diagnostics, directory, fileSystem, age };
  });

it.live("stores a call's log and audio under its thread and lists them", () =>
  Effect.gen(function* () {
    const { diagnostics, directory, fileSystem } = yield* store();
    yield* diagnostics.writeLog("call-1", new TextEncoder().encode("first\n"));
    yield* diagnostics.writeLog("call-1", new TextEncoder().encode("whole log\n"));
    yield* diagnostics.writeAudio("call-1", 1764515281031, bytes(10));

    expect(yield* fileSystem.readFileString(`${directory}/call-1/log.txt`)).toBe("whole log\n");
    const [call] = yield* diagnostics.list;
    expect(call).toMatchObject({
      threadId: "call-1",
      bytes: 20,
      log: { path: `${directory}/call-1/log.txt`, bytes: 10 },
      audio: { path: `${directory}/call-1/audio.flac`, bytes: 10, startedAtMs: 1764515281031 },
    });
    expect(yield* fileSystem.readDirectory(`${directory}/.incoming`)).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("sweeps calls past retention", () =>
  Effect.gen(function* () {
    const { diagnostics, age } = yield* store();
    yield* diagnostics.writeLog("old", bytes(5));
    yield* diagnostics.writeLog("recent", bytes(5));
    yield* age("old", 31);
    yield* age("recent", 29);

    yield* diagnostics.sweep;

    expect((yield* diagnostics.list).map((call) => call.threadId)).toEqual(["recent"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("deletes the oldest calls past the size cap and keeps the one just written", () =>
  Effect.gen(function* () {
    const { diagnostics, age } = yield* store({ maxBytes: 100 });
    yield* diagnostics.writeLog("oldest", bytes(40));
    yield* age("oldest", 3);
    yield* diagnostics.writeLog("older", bytes(40));
    yield* age("older", 2);

    yield* diagnostics.writeLog("newest", bytes(50));

    expect((yield* diagnostics.list).map((call) => call.threadId)).toEqual(["newest", "older"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("deletes every call older than the first that does not fit, however small", () =>
  Effect.gen(function* () {
    const { diagnostics, age } = yield* store({ maxBytes: 100 });
    yield* diagnostics.writeLog("small-oldest", bytes(5));
    yield* age("small-oldest", 3);
    yield* diagnostics.writeLog("big-older", bytes(60));
    yield* age("big-older", 2);

    yield* diagnostics.writeLog("newest", bytes(50));

    expect((yield* diagnostics.list).map((call) => call.threadId)).toEqual(["newest"]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("ignores stray files beside the calls", () =>
  Effect.gen(function* () {
    const { diagnostics, directory, fileSystem } = yield* store();
    yield* fileSystem.writeFileString(`${directory}/notes.txt`, "a reviewer's note");

    yield* diagnostics.writeLog("call-1", bytes(5));
    yield* diagnostics.sweep;

    expect((yield* diagnostics.list).map((call) => call.threadId)).toEqual(["call-1"]);
    expect(yield* fileSystem.exists(`${directory}/notes.txt`)).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("rejects an upload larger than the whole cap and stores nothing", () =>
  Effect.gen(function* () {
    const { diagnostics } = yield* store({ maxBytes: 100 });
    const error = yield* diagnostics.writeLog("big", bytes(101)).pipe(Effect.flip);
    expect(error._tag).toBe("VoiceDiagnosticsTooLargeError");
    expect(yield* diagnostics.list).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
