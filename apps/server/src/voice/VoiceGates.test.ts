import { expect, it } from "@effect/vitest";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { makeVoiceGates, readVerdict, voiceGateQuestion } from "./VoiceGates.ts";

const QUESTION = {
  heard: "Okay, wait.",
  agentSaid: "One more thing: the new",
  micLevel: { median: 0.059, peak: 0.115 },
};

function fakeClaude(answer: string, closed: Effect.Effect<void> = Effect.never) {
  const sessions = { opened: 0, closed: 0, models: [] as string[], questions: [] as string[] };
  const instance = {
    openVoiceGate: (options: { readonly model: string }) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          sessions.opened += 1;
          sessions.models.push(options.model);
          return {
            ask: (question: string) =>
              Effect.sync(() => {
                sessions.questions.push(question);
                return { text: answer, modelMs: 640, thinking: false };
              }),
            closed,
          };
        }),
        () =>
          Effect.sync(() => {
            sessions.closed += 1;
          }),
      ),
  } as unknown as ProviderInstance;
  const layer = Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
    getInstance: () => Effect.succeed(instance),
  });
  return { sessions, layer };
}

it("reads stop or go from the model's word, and nothing else", () => {
  expect(readVerdict("stop")).toBe("stop");
  expect(readVerdict(" Go.")).toBe("go");
  expect(readVerdict("I think stop")).toBeNull();
});

it("asks with the agent's words, his words, and how loud they were against his usual peak", () => {
  expect(voiceGateQuestion({ ...QUESTION, speakingPeak: 0.46 })).toBe(
    [
      'Assistant was saying: "One more thing: the new"',
      'Mic heard so far: "Okay, wait."',
      "Loudness: these words peaked at 25% of the user's usual peak.",
    ].join("\n"),
  );
  expect(voiceGateQuestion({ ...QUESTION, endsCall: true, speakingPeak: null })).toBe(
    [
      'Assistant was saying: "One more thing: the new"',
      "This line ends the call once it has played.",
      'Mic heard so far: "Okay, wait."',
    ].join("\n"),
  );
});

it.effect("keeps one gate per call while its subscription lives, and closes it after", () => {
  const claude = fakeClaude("stop");
  return Effect.gen(function* () {
    const gates = yield* makeVoiceGates();
    const before = yield* Effect.flip(gates.ask({ callId: "call-1", ...QUESTION }));
    expect(before.reason).toBe("notReady");

    const opened = gates.open({ callId: "call-1" });
    const subscription = yield* opened.pipe(Stream.take(1), Stream.runCollect);
    expect(subscription).toEqual([{ ready: true }]);
    expect(claude.sessions).toMatchObject({ opened: 1, closed: 1 });

    const live = yield* opened.pipe(Stream.runDrain, Effect.forkChild);
    yield* Effect.yieldNow;
    expect(yield* gates.ask({ callId: "call-1", ...QUESTION })).toEqual({
      verdict: "stop",
      modelMs: 640,
    });
    yield* Fiber.interrupt(live);
    expect(claude.sessions).toMatchObject({ opened: 2, closed: 2 });
    const after = yield* Effect.flip(gates.ask({ callId: "call-1", ...QUESTION }));
    expect(after.reason).toBe("notReady");
  }).pipe(Effect.provide(claude.layer));
});

it.effect("runs the gate on the model the phone picked, else on Sonnet 5.5", () => {
  const claude = fakeClaude("go");
  return Effect.gen(function* () {
    const gates = yield* makeVoiceGates();
    yield* gates
      .open({ callId: "call-1", model: "claude-haiku-4-5" })
      .pipe(Stream.take(1), Stream.runDrain);
    yield* gates.open({ callId: "call-2" }).pipe(Stream.take(1), Stream.runDrain);
    expect(claude.sessions.models).toEqual(["claude-haiku-4-5", "claude-sonnet-5-5"]);
  }).pipe(Effect.provide(claude.layer));
});

it.effect("fails an answer that is neither stop nor go, so the phone falls back", () => {
  const claude = fakeClaude("Probably stop.");
  return Effect.gen(function* () {
    const gates = yield* makeVoiceGates();
    const live = yield* gates.open({ callId: "call-1" }).pipe(Stream.runDrain, Effect.forkChild);
    yield* Effect.yieldNow;
    const error = yield* Effect.flip(gates.ask({ callId: "call-1", ...QUESTION }));
    expect(error.reason).toBe("unclear");
    yield* Fiber.interrupt(live);
  }).pipe(Effect.provide(claude.layer));
});

it.effect("opens a fresh gate when one breaks, reporting it not ready in between", () => {
  const claude = fakeClaude("go", Effect.void);
  return Effect.gen(function* () {
    const gates = yield* makeVoiceGates();
    const statuses = yield* gates
      .open({ callId: "call-1" })
      .pipe(Stream.take(3), Stream.runCollect, Effect.forkChild);
    yield* TestClock.adjust("5 seconds");
    expect(yield* Fiber.join(statuses)).toEqual([
      { ready: true },
      { ready: false },
      { ready: true },
    ]);
    expect(claude.sessions.opened).toBe(2);
  }).pipe(Effect.provide(claude.layer));
});
