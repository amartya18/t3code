import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as VoiceDiagnostics from "./VoiceDiagnostics.ts";

it.live("replaces a call's file and deletes only calls older than 30 days", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const diagnostics = yield* VoiceDiagnostics.VoiceDiagnostics;
    const directory = `${(yield* ServerConfig.ServerConfig).stateDir}/voice-diagnostics`;
    const log = (threadId: string, text: string) =>
      diagnostics.write(threadId, "log.txt", Stream.make(new TextEncoder().encode(text)));
    const age = Effect.fnUntraced(function* (name: string, days: number) {
      const at = DateTime.toDateUtc(DateTime.subtract(yield* DateTime.now, { days }));
      yield* fileSystem.utimes(`${directory}/${name}`, at, at);
    });
    yield* log("old", "old");
    yield* log("recent", "recent");
    yield* fileSystem.writeFileString(`${directory}/notes.txt`, "a reviewer's note");
    yield* age("notes.txt", 31);
    yield* age("old", 31);
    yield* age("recent", 29);

    yield* log("call", "half");
    yield* log("call", "whole");

    expect((yield* fileSystem.readDirectory(directory)).toSorted()).toEqual([
      "call",
      "notes.txt",
      "recent",
    ]);
    expect(yield* fileSystem.readDirectory(`${directory}/call`)).toEqual(["log.txt"]);
    expect(yield* fileSystem.readFileString(`${directory}/call/log.txt`)).toBe("whole");
  }).pipe(
    Effect.provide(
      VoiceDiagnostics.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-voice-diag-" })),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);
