import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { VoiceGateError } from "@t3tools/contracts/voiceGate";
import type { ProviderInstance, ProviderVoiceGate } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { makeVoiceGates } from "./VoiceGates.ts";

const ASK = { callId: "call-1", heard: "Okay, wait.", agentSaid: "One more thing: the new" };

function fakeClaude(answer: string, broken: ProviderVoiceGate["broken"] = Effect.never) {
  const questions: string[] = [];
  const instances: string[] = [];
  const openVoiceGate: ProviderInstance["openVoiceGate"] = () =>
    Effect.succeed({
      ask: (question) =>
        Effect.sync(() => questions.push(question)).pipe(
          Effect.as({ text: answer, modelMs: 640, thinking: false }),
        ),
      broken,
    });
  const layer = Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
    getInstance: (instanceId) =>
      Effect.sync(() => instances.push(instanceId)).pipe(
        Effect.as({ openVoiceGate } as ProviderInstance),
      ),
  });
  return { questions, instances, layer };
}

it.effect("answers only while the call's subscription lives", () =>
  Effect.gen(function* () {
    const gates = yield* makeVoiceGates();
    expect((yield* Effect.flip(gates.ask(ASK))).message).toBe("No gate for this call.");
    yield* gates.open(ASK).pipe(
      Stream.take(1),
      Stream.runForEach((status) =>
        Effect.gen(function* () {
          expect(status).toEqual({ ready: true });
          expect(yield* gates.ask(ASK)).toEqual({ verdict: "go" });
        }),
      ),
    );
    expect((yield* Effect.flip(gates.ask(ASK))).message).toBe("No gate for this call.");
  }).pipe(Effect.provide(fakeClaude(" Go.").layer)),
);

it.effect("opens the gate on the Claude account the phone names, else on main Claude", () => {
  const claude = fakeClaude("go");
  return Effect.gen(function* () {
    const gates = yield* makeVoiceGates();
    const mmp = ProviderInstanceId.make("claudeAgent_claude_mmp");
    yield* gates.open({ ...ASK, instanceId: mmp }).pipe(Stream.take(1), Stream.runDrain);
    yield* gates.open(ASK).pipe(Stream.take(1), Stream.runDrain);
    expect(claude.instances).toEqual(["claudeAgent_claude_mmp", "claudeAgent"]);
  }).pipe(Effect.provide(claude.layer));
});

it.effect("fails an answer that is neither stop nor go, so the phone falls back", () =>
  Effect.gen(function* () {
    const gates = yield* makeVoiceGates();
    yield* gates.open(ASK).pipe(
      Stream.take(1),
      Stream.runForEach(() => Effect.flip(gates.ask(ASK))),
    );
  }).pipe(Effect.provide(fakeClaude("Probably stop.").layer)),
);

it.effect("asks with the agent's words, his words, and how loud they were", () => {
  const claude = fakeClaude("stop");
  return Effect.gen(function* () {
    const gates = yield* makeVoiceGates();
    yield* gates.open(ASK).pipe(
      Stream.take(1),
      Stream.runForEach(() =>
        gates.ask(ASK).pipe(Effect.andThen(gates.ask({ ...ASK, endsCall: true, loudness: 0.25 }))),
      ),
    );
    expect(claude.questions).toEqual([
      'Assistant was saying: "One more thing: the new"\nMic heard so far: "Okay, wait."',
      [
        'Assistant was saying: "One more thing: the new"',
        "This line ends the call once it has played.",
        'Mic heard so far: "Okay, wait."',
        "Loudness: these words peaked at 25% of the user's usual peak.",
      ].join("\n"),
    ]);
  }).pipe(Effect.provide(claude.layer));
});

it.effect("opens a fresh gate when one breaks, reporting it not ready in between", () =>
  Effect.gen(function* () {
    const gates = yield* makeVoiceGates();
    const statuses = yield* gates
      .open(ASK)
      .pipe(Stream.take(3), Stream.runCollect, Effect.forkChild);
    yield* TestClock.adjust("5 seconds");
    expect(yield* Fiber.join(statuses)).toEqual([
      { ready: true },
      { ready: false },
      { ready: true },
    ]);
  }).pipe(
    Effect.provide(
      fakeClaude("go", Effect.fail(new VoiceGateError({ message: "claude exited" }))).layer,
    ),
  ),
);
