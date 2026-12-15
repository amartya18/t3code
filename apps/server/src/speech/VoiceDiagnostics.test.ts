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

it.live("replaces a call's file and keeps calls of any age", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const diagnostics = yield* VoiceDiagnostics.VoiceDiagnostics;
    const directory = `${(yield* ServerConfig.ServerConfig).stateDir}/voice-diagnostics`;
    const log = (threadId: string, text: string) =>
      diagnostics.write(threadId, "log.txt", Stream.make(new TextEncoder().encode(text)));
    yield* log("old", "old");
    const longAgo = DateTime.toDateUtc(DateTime.subtract(yield* DateTime.now, { days: 400 }));
    yield* fileSystem.utimes(`${directory}/old`, longAgo, longAgo);

    yield* log("call", "half");
    yield* log("call", "whole");

    expect((yield* fileSystem.readDirectory(directory)).toSorted()).toEqual(["call", "old"]);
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
