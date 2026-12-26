import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { type ClaudeSettings } from "@t3tools/contracts/settings";
import { VoiceGateError } from "@t3tools/contracts/voiceGate";
import type { ProviderVoiceGate } from "@t3tools/provider-core/server/driver";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { hasClaudeManagedMcpConfig, makeClaudeEnvironment } from "./ClaudeHome.ts";

const MODEL = "claude-sonnet-5-5";
const ANSWER_TIMEOUT = "3 seconds";
const STUCK_TIMEOUT = "30 seconds";

type OpenSession = (
  input: Parameters<typeof ClaudeSdk.query>[0],
) => AsyncIterable<ClaudeSdk.SDKMessage> & Pick<ClaudeSdk.Query, "close">;

const failed = (message: string) => new VoiceGateError({ message });

/**
 * One Claude process, kept for the scope. Each question is followed by `/clear`, which makes no
 * model call, so no question sees an earlier one. Returns once the first `/clear` is answered.
 */
export const openClaudeVoiceGate = Effect.fn("openClaudeVoiceGate")(function* (
  settings: Pick<ClaudeSettings, "binaryPath" | "homePath">,
  processEnv: NodeJS.ProcessEnv,
  systemPrompt: string,
  openSession: OpenSession = ClaudeSdk.query,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const scope = yield* Effect.scope;
  const oneAtATime = yield* Semaphore.make(1);
  const prompts = yield* Queue.unbounded<ClaudeSdk.SDKUserMessage>();
  const results = yield* Queue.unbounded<
    { readonly message: ClaudeSdk.SDKResultMessage; readonly thinking: boolean },
    VoiceGateError
  >();
  let thinking = false;
  const options: ClaudeSdk.Options = {
    pathToClaudeCodeExecutable: settings.binaryPath || "claude",
    // An empty folder, so no project's CLAUDE.md reaches the gate.
    cwd: yield* fileSystem
      .makeTempDirectoryScoped({ prefix: "t3code-voice-gate-" })
      .pipe(Effect.mapError((cause) => failed(`no working folder: ${cause.message}`))),
    env: {
      ...(yield* makeClaudeEnvironment(settings, processEnv)),
      // The gate runs on the subscription only; a key in the server's env would bill every call.
      ANTHROPIC_API_KEY: undefined,
      ANTHROPIC_AUTH_TOKEN: undefined,
      ENABLE_CLAUDEAI_MCP_SERVERS: "false",
      MAX_THINKING_TOKENS: "0",
    },
    model: MODEL,
    systemPrompt,
    tools: [],
    settingSources: [],
    strictMcpConfig: !(yield* hasClaudeManagedMcpConfig()),
    persistSession: false,
    thinking: { type: "disabled" },
    effort: "low",
    permissionMode: "dontAsk",
  };
  const session = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        openSession({ prompt: Stream.toAsyncIterable(Stream.fromQueue(prompts)), options }),
      catch: (cause) => failed(`could not start claude: ${String(cause)}`),
    }),
    (session) => Effect.sync(() => session.close()),
  );
  yield* Stream.fromAsyncIterable(session, (cause) => failed(String(cause))).pipe(
    Stream.runForEach((message) => {
      if (message.type === "assistant") {
        thinking ||= message.message.content.some((block) => /thinking$/.test(block.type));
      }
      if (message.type === "result") {
        const answer = { message, thinking };
        thinking = false;
        return Queue.offer(results, answer);
      }
      if (message.type !== "system" || message.subtype !== "init") return Effect.void;
      return message.apiKeySource === "none"
        ? Effect.void
        : Effect.fail(failed(`claude would bill an API key (${message.apiKeySource})`));
    }),
    Effect.andThen(Effect.fail(failed("claude exited"))),
    Effect.catch((error) => Queue.fail(results, error)),
    Effect.forkScoped,
  );

  const say = Effect.fnUntraced(function* (content: string) {
    yield* Queue.offer(prompts, {
      type: "user",
      message: { role: "user", content },
      parent_tool_use_id: null,
    });
    const { message: result, thinking } = yield* Queue.take(results).pipe(
      Effect.timeoutOrElse({
        duration: STUCK_TIMEOUT,
        orElse: () => {
          const stuck = failed(`no answer in ${STUCK_TIMEOUT}`);
          return Queue.fail(results, stuck).pipe(Effect.andThen(Effect.fail(stuck)));
        },
      }),
    );
    if (result.subtype === "success" && !result.is_error) {
      return { text: result.result, thinking };
    }
    return yield* failed(result.subtype === "success" ? result.result : result.errors.join("\n"));
  });
  yield* say("/clear");

  const gate: ProviderVoiceGate = {
    // The round trip outlives a caller that gave up, so a late answer never meets the next question.
    ask: (question) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          yield* restore(Semaphore.take(oneAtATime, 1));
          const answer = yield* Effect.forkIn(Effect.timed(say(question)), scope);
          yield* Fiber.await(answer).pipe(
            Effect.andThen(say("/clear")),
            Effect.ensuring(Semaphore.release(oneAtATime, 1)),
            Effect.ignore,
            Effect.forkIn(scope),
          );
          const [took, said] = yield* restore(Fiber.join(answer));
          return { ...said, modelMs: Duration.toMillis(took) };
        }),
      ).pipe(
        Effect.timeoutOrElse({
          duration: ANSWER_TIMEOUT,
          orElse: () => Effect.fail(failed(`no answer in ${ANSWER_TIMEOUT}`)),
        }),
      ),
    broken: Queue.await(results).pipe(Effect.andThen(Effect.never)),
  };
  return gate;
});
