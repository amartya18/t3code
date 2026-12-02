import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { Command } from "effect/cli";

import * as VoiceDiagnostics from "../speech/VoiceDiagnostics.ts";
import { baseDirFlag } from "./config.ts";
import { resolveLocalServerPaths } from "./theme.ts";
import { jsonFlag, printJson } from "./thread.ts";

const kib = (bytes: number) => `${Math.ceil(bytes / 1024)} KiB`;

function formatVoiceCalls(
  calls: ReadonlyArray<VoiceDiagnostics.VoiceCallDiagnostics>,
  directory: string,
): string {
  if (calls.length === 0) return `No voice diagnostics in ${directory}.`;
  return calls
    .map((call) =>
      [
        `${call.threadId}  received ${DateTime.formatIso(DateTime.makeUnsafe(call.receivedAtMs))}`,
        `  log:   ${call.log === null ? "none" : `${call.log.path} (${kib(call.log.bytes)})`}`,
        `  audio: ${
          call.audio === null
            ? "none"
            : `${call.audio.path} (${kib(call.audio.bytes)}${
                call.audio.startedAtMs === null
                  ? ""
                  : `, first sample ${DateTime.formatIso(DateTime.makeUnsafe(call.audio.startedAtMs))}`
              })`
        }`,
      ].join("\n"),
    )
    .join("\n\n");
}

const listCommand = Command.make("list", {
  baseDir: baseDirFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "List voice calls with diagnostics, newest first, with the paths of each call's log and audio.",
  ),
  Command.withHandler(
    Effect.fn("cli.voiceDiagnostics.list")(function* (flags) {
      const directory = VoiceDiagnostics.directoryFor(
        (yield* resolveLocalServerPaths(flags.baseDir)).stateDir,
        yield* Path.Path,
      );
      const store = yield* VoiceDiagnostics.make(directory, yield* VoiceDiagnostics.limitsConfig);
      const calls = yield* store.list;
      yield* flags.json ? printJson(calls) : Console.log(formatVoiceCalls(calls, store.directory));
    }),
  ),
);

export const voiceDiagnosticsCommand = Command.make("voice-diagnostics").pipe(
  Command.withDescription(
    "Find the voice call logs and recordings that phones sent with Voice diagnostics on.",
  ),
  Command.withSubcommands([listCommand]),
);
