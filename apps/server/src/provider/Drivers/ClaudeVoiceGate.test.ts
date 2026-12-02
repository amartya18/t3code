import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/process";

import { openClaudeVoiceGate } from "./ClaudeVoiceGate.ts";

const SETTINGS = { binaryPath: "claude", homePath: "" };
const GATE = { model: "claude-sonnet-5-5", systemPrompt: "Answer stop or go." };

function fakeClaude(release: Deferred.Deferred<void>) {
  return Effect.gen(function* () {
    const stdout = yield* Queue.unbounded<string>();
    const spawned = { count: 0, args: [] as ReadonlyArray<string> };
    const emit = (line: object) => Queue.offer(stdout, `${JSON.stringify(line)}\n`);
    const answer = Effect.fnUntraced(function* (content: string) {
      if (content === "/clear") return yield* emit({ type: "result", result: "" });
      if (content.includes("slow")) yield* Deferred.await(release);
      const verdict = content.includes("slow") ? "go" : "stop";
      yield* emit({ type: "assistant", message: { content: [{ type: "text", text: verdict }] } });
      yield* emit({ type: "result", result: verdict });
    });
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        spawned.count += 1;
        spawned.args = (command as unknown as { args: ReadonlyArray<string> }).args;
        const stdin = (
          command as unknown as { options: { stdin: { stream: Stream.Stream<Uint8Array> } } }
        ).options.stdin.stream;
        yield* emit({ type: "system", subtype: "init", apiKeySource: "none" });
        yield* stdin.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runForEach((line) => answer(JSON.parse(line).message.content)),
          Effect.forkScoped,
        );
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.never,
          isRunning: Effect.succeed(true),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.fromQueue(stdout).pipe(Stream.encodeText),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
    );
    return { spawned, layer: Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner) };
  });
}

it.effect("a late answer fails only its own ask, and the next ask gets its own verdict", () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    const claude = yield* fakeClaude(release);
    const gate = yield* openClaudeVoiceGate(SETTINGS, {}, GATE).pipe(Effect.provide(claude.layer));

    const slow = yield* gate.ask("a slow question").pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust("3 seconds");
    expect((yield* Fiber.join(slow)).message).toBe("no answer in 3 seconds");

    yield* Deferred.succeed(release, undefined);
    const next = yield* gate.ask("wait, stop");
    expect(next.text).toBe("stop");
    expect(claude.spawned.count).toBe(1);
    expect(claude.spawned.args.join(" ")).toContain("--thinking=disabled --effort low");
    expect(yield* gate.closed.pipe(Effect.timeoutOption("0 millis"))).toStrictEqual(
      expect.objectContaining({ _tag: "None" }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a CLI that answers nothing for 30 seconds breaks the gate", () =>
  Effect.gen(function* () {
    const claude = yield* fakeClaude(yield* Deferred.make<void>());
    const gate = yield* openClaudeVoiceGate(SETTINGS, {}, GATE).pipe(Effect.provide(claude.layer));

    yield* gate.ask("a slow question").pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust("3 seconds");
    yield* TestClock.adjust("30 seconds");
    yield* gate.closed;
    expect((yield* Effect.flip(gate.ask("wait, stop"))).message).toBe("no answer in 30 seconds");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
