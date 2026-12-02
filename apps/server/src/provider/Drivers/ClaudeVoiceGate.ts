import { type ClaudeSettings, VoiceGateError } from "@t3tools/contracts";
import type {
  ProviderVoiceGate,
  ProviderVoiceGateAnswer,
} from "@t3tools/provider-core/server/driver";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { hasClaudeManagedMcpConfig, makeClaudeEnvironment } from "./ClaudeHome.ts";

// Amar's gate runs on the subscription only; a key in the server's env would bill every call.
const API_KEY_VARIABLES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];

const Line = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("system"),
    subtype: Schema.String,
    apiKeySource: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("assistant"),
    message: Schema.Struct({
      content: Schema.Array(
        Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) }),
      ),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("result"),
    is_error: Schema.optionalKey(Schema.Boolean),
    result: Schema.optionalKey(Schema.String),
  }),
]);
const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(Line));
const encodeUserLine = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("user"),
      message: Schema.Struct({ role: Schema.Literal("user"), content: Schema.String }),
    }),
  ),
);

interface Turn {
  readonly done: Deferred.Deferred<ProviderVoiceGateAnswer, VoiceGateError>;
  readonly sentAtMs: number;
  text: string;
  thinking: boolean;
}

const failed = (message: string) => new VoiceGateError({ reason: "failed", message });

const ANSWER_TIMEOUT = "3 seconds";
const START_TIMEOUT = "30 seconds";
const STALL_TIMEOUT = "30 seconds";

/**
 * One Claude CLI process in stream-json mode, kept for the scope. Each question is followed by
 * `/clear`, which makes no model call, so no question sees an earlier one. Returns once the
 * process has answered its first `/clear`, so the gate is warm.
 */
export const openClaudeVoiceGate = Effect.fn("openClaudeVoiceGate")(function* (
  settings: Pick<ClaudeSettings, "binaryPath" | "homePath">,
  processEnv: NodeJS.ProcessEnv,
  input: { readonly model: string; readonly systemPrompt: string },
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const env = { ...(yield* makeClaudeEnvironment(settings, processEnv)) };
  for (const name of API_KEY_VARIABLES) delete env[name];
  env.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
  env.MAX_THINKING_TOKENS = "0";
  // An empty folder, so no project's CLAUDE.md reaches the gate.
  const cwd = yield* fileSystem
    .makeTempDirectoryScoped({ prefix: "t3code-voice-gate-" })
    .pipe(Effect.mapError((cause) => failed(`no working folder: ${cause.message}`)));
  const spawnCommand = yield* resolveSpawnCommand(
    settings.binaryPath || "claude",
    [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      input.model,
      "--system-prompt",
      input.systemPrompt,
      "--tools",
      "",
      "--setting-sources",
      "",
      "--no-session-persistence",
      "--thinking=disabled",
      // Haiku 4.5 has no effort levels; Claude Code ignores the flag for it.
      "--effort",
      "low",
      ...((yield* hasClaudeManagedMcpConfig()) ? [] : ["--strict-mcp-config"]),
      "--permission-mode",
      "dontAsk",
    ],
    { env },
  );
  const stdin = yield* Queue.unbounded<string, Cause.Done>();
  const child = yield* spawner
    .spawn(
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        env,
        cwd,
        shell: spawnCommand.shell,
        stdin: { stream: Stream.encodeText(Stream.fromQueue(stdin)) },
        forceKillAfter: "1 second",
      }),
    )
    .pipe(Effect.mapError((cause) => failed(`could not start claude: ${String(cause)}`)));

  const turns: Array<Turn> = [];
  let broken: VoiceGateError | null = null;
  let stderrTail = "";
  const closed = yield* Deferred.make<void>();

  /** The gate takes no more questions; its owner sees `closed` and ends the scope, killing the CLI. */
  const breakGate = (error: VoiceGateError) =>
    Effect.suspend(() => {
      broken ??= error;
      const left = turns.splice(0);
      return Effect.forEach(left, (turn) => Deferred.fail(turn.done, error), {
        discard: true,
      }).pipe(Effect.andThen(Deferred.succeed(closed, undefined)));
    });

  const onLine = Effect.fnUntraced(function* (raw: string) {
    const line = decodeLine(raw);
    if (line._tag === "None") return;
    const turn = turns[0];
    switch (line.value.type) {
      case "system":
        if (line.value.subtype !== "init") return;
        yield* Effect.logInfo("voice gate: claude is up", {
          apiKeySource: line.value.apiKeySource ?? "unknown",
        });
        if (line.value.apiKeySource !== "none") {
          yield* breakGate(
            failed(`claude would bill an API key (${line.value.apiKeySource ?? "unknown"})`),
          );
        }
        return;
      case "assistant":
        if (turn === undefined) return;
        for (const block of line.value.message.content) {
          if (block.type === "text") turn.text += block.text ?? "";
          if (block.type === "thinking" || block.type === "redacted_thinking") {
            turn.thinking = true;
          }
        }
        return;
      case "result": {
        if (turn === undefined) return;
        turns.shift();
        const doneAtMs = yield* Clock.currentTimeMillis;
        if (line.value.is_error === true) {
          yield* Deferred.fail(turn.done, failed(line.value.result ?? "claude reported an error"));
          return;
        }
        yield* Deferred.succeed(turn.done, {
          text: turn.text === "" ? (line.value.result ?? "") : turn.text,
          modelMs: doneAtMs - turn.sentAtMs,
          thinking: turn.thinking,
        });
      }
    }
  });

  yield* child.stderr.pipe(
    Stream.decodeText(),
    Stream.runForEach((chunk) =>
      Effect.sync(() => {
        stderrTail = (stderrTail + chunk).slice(-500);
      }),
    ),
    Effect.ignore,
    Effect.forkScoped,
  );
  yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(onLine),
    Effect.ignore,
    Effect.andThen(
      Effect.suspend(() =>
        breakGate(
          failed(`claude exited${stderrTail.trim() === "" ? "" : `: ${stderrTail.trim()}`}`),
        ),
      ),
    ),
    Effect.forkScoped,
  );
  yield* Effect.addFinalizer(() => Queue.end(stdin));

  const send = Effect.fnUntraced(function* (content: string) {
    if (broken !== null) return yield* broken;
    const turn: Turn = {
      done: yield* Deferred.make<ProviderVoiceGateAnswer, VoiceGateError>(),
      sentAtMs: yield* Clock.currentTimeMillis,
      text: "",
      thinking: false,
    };
    turns.push(turn);
    yield* Queue.offer(
      stdin,
      `${encodeUserLine({ type: "user", message: { role: "user", content } })}\n`,
    );
    return turn.done;
  });

  const gateScope = yield* Effect.scope;
  const one = yield* Semaphore.make(1);
  let clearing = yield* send("/clear");
  yield* Deferred.await(clearing).pipe(
    Effect.timeoutOrElse({
      duration: START_TIMEOUT,
      orElse: () => Effect.fail(failed("claude did not start")),
    }),
  );

  const breakIfStalled = Effect.suspend(() =>
    Deferred.await(clearing).pipe(
      Effect.timeoutOrElse({
        duration: STALL_TIMEOUT,
        orElse: () => breakGate(failed(`no answer in ${STALL_TIMEOUT}`)),
      }),
      Effect.ignore,
      Effect.forkIn(gateScope),
    ),
  );

  const gate: ProviderVoiceGate = {
    ask: (question) =>
      Semaphore.withPermits(
        one,
        1,
      )(
        Effect.gen(function* () {
          yield* Deferred.await(clearing).pipe(Effect.ignore);
          // Answers match questions by order, so a late answer still lands on its own turn.
          const turn = yield* Effect.uninterruptible(
            Effect.gen(function* () {
              const answer = yield* send(question);
              clearing = yield* send("/clear");
              return answer;
            }),
          );
          return yield* Deferred.await(turn);
        }),
      ).pipe(
        Effect.timeoutOrElse({
          duration: ANSWER_TIMEOUT,
          orElse: () =>
            breakIfStalled.pipe(
              Effect.andThen(Effect.fail(failed(`no answer in ${ANSWER_TIMEOUT}`))),
            ),
        }),
      ),
    closed: Deferred.await(closed),
  };
  return gate;
});
