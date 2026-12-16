import * as Deferred from "effect/Deferred";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Hex from "effect/encoding/Hex";
import * as Schema from "effect/Schema";
import {
  CommandId,
  MessageId,
  type LiveVoiceInput,
  type LiveVoiceEvent,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts";
import { resolveT3McpToolName } from "@t3tools/shared/t3McpToolPresentation";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as AgentCalls from "../agentCall/AgentCalls.ts";
import {
  INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT,
  type AuthenticatedSession,
} from "../auth/EnvironmentAuth.ts";
import { ServerConfig, telemetryChannel } from "../config.ts";
import * as HomeService from "../home/HomeService.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { openCodex, type HistoryLine } from "./liveCodex.ts";
import { isLiveFailure, LiveFailure, LiveTrace, type LiveEvent } from "./liveProtocol.ts";

interface VoiceLease {
  readonly sessionId: string;
  readonly stop: Deferred.Deferred<void>;
  readonly released: Deferred.Deferred<void>;
}

class ActiveCall extends Context.Reference<{ active?: VoiceLease }>("t3/voice/ActiveCall", {
  defaultValue: () => ({}),
}) {}

const claim = Effect.fn("LiveVoice.claim")(function* (sessionId: string) {
  const owner = yield* ActiveCall;
  const previous = owner.active;
  if (previous) {
    if (previous.sessionId !== sessionId) return yield* Effect.fail("busy");
    yield* Deferred.succeed(previous.stop, undefined);
    yield* Deferred.await(previous.released).pipe(Effect.timeout("5 seconds"));
  }
  const lease = {
    sessionId,
    stop: yield* Deferred.make<void>(),
    released: yield* Deferred.make<void>(),
  };
  return yield* Effect.acquireRelease(
    Effect.suspend(() => {
      if (owner.active) return Effect.fail("busy");
      owner.active = lease;
      return Effect.succeed(lease);
    }),
    () =>
      Effect.suspend(() => {
        delete owner.active;
        return Deferred.succeed(lease.released, undefined);
      }),
  );
});

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const readLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ role: Schema.Literals(["user", "assistant"]), text: Schema.String }),
  ),
);

const resume = Effect.fn("LiveVoice.resume")(function* (file: FileSystem.File) {
  const { size, mtime } = yield* file.stat;
  if (
    size === 0n ||
    (yield* Clock.currentTimeMillis) - (Option.getOrNull(mtime)?.getTime() ?? 0) > 900_000
  )
    return [];
  if (size > 4096n) yield* file.seek(size - 4096n, "start");
  const buffer = yield* file.readAlloc(4096);
  const tail = new TextDecoder().decode(Option.getOrUndefined(buffer));
  return tail
    .split("\n")
    .slice(size > 4096n ? 1 : 0)
    .flatMap((line) => Option.toArray(readLine(line)))
    .slice(-24);
});

const plainText = (text: string) => text.replace(/\[([^\]]+)\]\(t3-thread:[^)]+\)/g, "$1");

function isRoutingReply(text: string) {
  const reply = plainText(text);
  return (
    reply.length <= 120 &&
    /^(?:I(?:['’]ve)? )?(?:asked|sent|forwarded|passed|handed|routed)\b/i.test(reply) &&
    /\borchestrator\b/i.test(reply) &&
    !/[\d?!:\n]/.test(reply)
  );
}

function history(messages: readonly OrchestrationV2ConversationMessage[], previous: HistoryLine[]) {
  const items: HistoryLine[] = [];
  let remaining = 3500;
  for (const msg of messages.toReversed()) {
    if (
      (msg.notification && msg.notification.source?.kind !== "home") ||
      msg.streaming ||
      msg.role === "system" ||
      msg.workflowScript ||
      msg.idleCompaction ||
      (msg.role === "user" && msg.createdBy !== "user" && !msg.voiceRelay && !msg.notification)
    )
      continue;
    const source = msg.notification?.source;
    const notice = source?.kind === "home" ? source : undefined;
    if (notice?.notice === "ask") continue;
    const text = (notice ? (notice.text ?? "") : msg.text).trim().slice(0, 800);
    if (!text || Buffer.byteLength(text) > remaining) continue;
    remaining -= Buffer.byteLength(text);
    items.unshift({ role: notice ? "assistant" : msg.role, text });
  }
  return items.concat(previous);
}

export const makeLiveVoice = Effect.fn("LiveVoice.make")(function* (session: AuthenticatedSession) {
  const config = yield* ServerConfig;
  const enabled =
    telemetryChannel === "dev" &&
    (yield* HostProcess.Environment).T3CODE_GPT_LIVE === "1" &&
    (session.subject === "one-time-token" ||
      session.subject === INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT) &&
    session.method !== "browser-session-cookie";
  const home = yield* HomeService.HomeService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const calls = yield* AgentCalls.AgentCalls;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const digest = (...keys: string[]) =>
    crypto
      .digest(Digest.sha256, new TextEncoder().encode(encode(keys)))
      .pipe(Effect.map(Hex.encode));
  const codexContext = Context.make(FileSystem.FileSystem, fs).pipe(
    Context.add(Path.Path, path),
    Context.add(
      ChildProcessSpawner.ChildProcessSpawner,
      yield* ChildProcessSpawner.ChildProcessSpawner,
    ),
  );

  const connect = Effect.fn("LiveVoice.connect")(function* (
    { main, offer, questions }: LiveVoiceInput,
    trace: LiveTrace,
  ) {
    if (
      !enabled ||
      !offer.startsWith("v=0") ||
      !offer.includes("m=audio ") ||
      offer.includes("m=video ")
    )
      return yield* Effect.fail("unavailable");
    const current = Effect.gen(function* () {
      if ((yield* home.liveThreadId) !== main) return yield* Effect.fail("changed");
      return yield* home.liveOrchestratorThreadId;
    });
    const worker = yield* current;
    const shell = yield* threads.getThreadShell(main);
    if (!shell) return yield* Effect.fail("unavailable");
    const lease = yield* claim(session.sessionId);
    const run = Effect.gen(function* () {
      yield* calls.voiceSession({ voiceThreadId: yield* random.uuidV4(), peer: main });
      const key = yield* digest(session.sessionId, main, worker);
      const dir = path.join(config.stateDir, "live-voice");
      yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 });
      const file = yield* fs.open(path.join(dir, key + ".jsonl"), {
        flag: "a+",
        mode: 0o600,
        noFollow: true,
      });
      const previous = yield* resume(file);
      const codex = yield* openCodex(trace).pipe(Effect.provideContext(codexContext));
      const { messages } = yield* threads.getThreadRecords(main, ["messages"], {
        recentMessageLimit: 24,
      });
      yield* codex.start(offer, history(messages, previous), questions);
      const requireCurrent = Effect.gen(function* () {
        if ((yield* current) !== worker)
          return yield* trace.fail(new LiveFailure({ kind: "changed" }));
      });
      const prefix = `live-voice:${key}:`;
      const handle = Effect.fn("LiveVoice.handle")(function* (event: LiveEvent) {
        if (event.type === "transcript") {
          yield* file.writeAll(new TextEncoder().encode(encode(event) + "\n"));
        }
        if (event.type === "answer") yield* trace.answered;
        if (event.type !== "handoff") return [event];
        yield* requireCurrent;
        const id = prefix + (yield* digest(event.id));
        yield* threads.sendToThread({
          threadId: main,
          projectId: shell.projectId,
          commandId: CommandId.make(id),
          messageId: MessageId.make(id),
          text: event.text,
          voiceRelay: {},
          createdBy: "agent",
          creationSource: "mobile",
          attachments: [],
          mode: "auto",
        });
        return [];
      });
      const spoken = new Set<string>();
      const news = orchestrator.streamDomainEvents.pipe(
        Stream.filter((event) => event.threadId === main),
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            let text: string | undefined;
            if (event.type === "message.updated") {
              const source = event.payload.notification?.source;
              if (source?.kind !== "home" || !source.text || spoken.has(event.payload.id)) return;
              spoken.add(event.payload.id);
              const options = source.questions?.flatMap((q) => q.options.map((o) => o.label)) ?? [];
              text = [source.title, source.text, ...options].join(". ");
            } else if (event.type === "run.updated") {
              const run = event.payload;
              if ((run.status !== "completed" && run.status !== "failed") || spoken.has(run.id))
                return;
              spoken.add(run.id);
              const records = yield* threads.getThreadRecords(main, ["messages", "turnItems"], {
                messageRunIds: [run.id],
                turnItemRunIds: [run.id],
                turnItemTypes: ["dynamic_tool"],
              });
              const requests = records.messages.filter(
                (m) => m.voiceRelay && m.id.startsWith(prefix),
              );
              if (!requests.length) return;
              text =
                run.status === "failed"
                  ? "Main could not complete that request."
                  : records.messages
                      .findLast((m) => m.role === "assistant" && !m.notification && !m.streaming)
                      ?.text.trim();
              if (
                requests.length === 1 &&
                text &&
                isRoutingReply(text) &&
                records.turnItems.some(
                  (item) =>
                    item.type === "dynamic_tool" &&
                    item.status === "completed" &&
                    resolveT3McpToolName(item.toolName ?? "") === "t3_orchestrator_send" &&
                    !compactDynamicToolOutput(item.output)?.isError,
                )
              )
                return;
            }
            if (!text) return;
            yield* requireCurrent;
            const speech = plainText(text).slice(0, 1600);
            yield* codex.speak(speech);
          }),
        ),
      );
      const monitor = Effect.forever(
        Effect.sleep("30 seconds").pipe(
          Effect.andThen(requireCurrent),
          Effect.andThen(codex.check),
        ),
      );
      return codex.events.pipe(
        Stream.mapEffect(handle),
        Stream.flattenIterable,
        Stream.mergeEffect(news),
        Stream.mergeEffect(monitor),
      );
    });
    return Stream.unwrap(run).pipe(
      Stream.interruptWhen(
        Deferred.await(lease.stop).pipe(
          Effect.andThen(trace.note(new LiveFailure({ kind: "takeover" }))),
        ),
      ),
      Stream.interruptWhen(
        Effect.sleep("10 minutes").pipe(
          Effect.andThen(trace.note(new LiveFailure({ kind: "cap" }))),
        ),
      ),
    );
  });
  const known = ["busy", "changed", "version", "invalid", "closed"];
  return (input: LiveVoiceInput): Stream.Stream<LiveVoiceEvent> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const trace = new LiveTrace(yield* Clock.currentTimeMillis);
        let end: LiveFailure | string = "ended";
        return Stream.unwrap(connect(input, trace)).pipe(
          Stream.catch((reason) => {
            end = isLiveFailure(reason)
              ? reason
              : known.includes(String(reason))
                ? String(reason)
                : "unavailable";
            return Stream.empty;
          }),
          Stream.onExit((exit) =>
            trace
              .report(
                Exit.isSuccess(exit)
                  ? end
                  : Cause.hasInterruptsOnly(exit.cause)
                    ? "client"
                    : "defect",
              )
              .pipe(
                Effect.flatMap((report) =>
                  Effect.logInfo("Live voice stopped", { call: input.callId, ...report }),
                ),
              ),
          ),
          Stream.concat(Stream.make({ type: "ended" } as const)),
        );
      }),
    );
});
