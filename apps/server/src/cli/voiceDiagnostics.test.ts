// @effect-diagnostics nodeBuiltinImport:off - CLI integration exercises the filesystem boundary.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import { cli } from "../binCli.ts";

const runCli = (args: ReadonlyArray<string>) => Command.runWith(cli, { version: "0.0.0" })(args);

it.effect("t3 voice-diagnostics list prints each call's files as JSON", () =>
  Effect.gen(function* () {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-voice-diag-cli-"));
    const call = NodePath.join(baseDir, "userdata", "voice-diagnostics", "call-1");
    NodeFS.mkdirSync(call, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(call, "log.txt"), "line\n");
    NodeFS.writeFileSync(NodePath.join(call, "audio.flac"), new Uint8Array(3));
    NodeFS.writeFileSync(
      NodePath.join(call, "audio.json"),
      JSON.stringify({ startedAtMs: 5, startedAt: "x", sampleRate: 16_000 }),
    );

    yield* runCli(["voice-diagnostics", "list", "--json", "--base-dir", baseDir]);

    const [printed] = yield* TestConsole.logLines;
    const [listed] = JSON.parse(String(printed));
    assert.deepInclude(listed, {
      threadId: "call-1",
      bytes: 8,
      log: { path: NodePath.join(call, "log.txt"), bytes: 5 },
      audio: { path: NodePath.join(call, "audio.flac"), bytes: 3, startedAtMs: 5 },
    });
  }).pipe(
    Effect.provide(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer, TestConsole.layer),
    ),
  ),
);

it.effect("t3 voice-diagnostics list prints paths without --json", () =>
  Effect.gen(function* () {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-voice-diag-cli-"));
    const call = NodePath.join(baseDir, "userdata", "voice-diagnostics", "call-1");
    NodeFS.mkdirSync(call, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(call, "log.txt"), "line\n");

    yield* runCli(["voice-diagnostics", "list", "--base-dir", baseDir]);

    const printed = (yield* TestConsole.logLines).join("\n");
    assert.include(printed, `log:   ${NodePath.join(call, "log.txt")} (1 KiB)`);
    assert.include(printed, "audio: none");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer, TestConsole.layer),
    ),
  ),
);
