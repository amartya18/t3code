import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type VoiceGateAskInput,
  VoiceGateError,
  type VoiceGateOpenInput,
  type VoiceGateStatus,
} from "@t3tools/contracts/voiceGate";
import type { ProviderVoiceGate } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";

const GATE_INSTANCE = ProviderInstanceId.make("claudeAgent");

const VOICE_GATE_PROMPT = `You gate barge-ins for a voice assistant. While the assistant was talking aloud, the phone's mic picked up words, and its voice is ducked. You see the last few seconds the assistant said and the words the mic heard so far. The mic text may be only the first word or two of what the user is saying.

Answer "go" (keep talking) when the words take nothing from the assistant: a lone listening sound or acknowledgement with nothing after it, said while the assistant is mid-explanation; or the mic hearing the assistant's own voice, such as words that repeat or garble what it just said.
Answer "stop" (the user is taking the turn) for anything else: a question, an objection or correction, an answer to something the assistant asked, a request to wait or stop, or the opening words of a new sentence, even if it is cut off after a word or two.

You may also see how loud the mic was while it heard the words, against the user's usual peak when talking to the assistant. Sound far quieter than usual may be the assistant's own echo, a mutter to someone else, or noise the transcriber turned into words.

You may also be told the assistant's line ends the call. Then "go" lets it finish and hang up, and "stop" keeps the call open: judge which the user wants.

Output exactly one word, stop or go, and nothing else.`;

function voiceGateQuestion({ heard, agentSaid, endsCall, loudness }: VoiceGateAskInput) {
  const lines = [`Assistant was saying: "${agentSaid}"`];
  if (endsCall) lines.push("This line ends the call once it has played.");
  lines.push(`Mic heard so far: "${heard}"`);
  if (loudness !== undefined) {
    const share = Math.round(loudness * 100);
    lines.push(`Loudness: these words peaked at ${share}% of the user's usual peak.`);
  }
  return lines.join("\n");
}

export const makeVoiceGates = Effect.fn("VoiceGates.make")(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const gates = new Map<string, ProviderVoiceGate>();

  const open = ({ callId, instanceId }: VoiceGateOpenInput): Stream.Stream<VoiceGateStatus> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const instance = yield* registry.getInstance(instanceId ?? GATE_INSTANCE);
        if (instance?.openVoiceGate === undefined) {
          return yield* new VoiceGateError({
            message: "This server has no Claude instance for the voice gate.",
          });
        }
        const gate = yield* instance.openVoiceGate(VOICE_GATE_PROMPT);
        gates.set(callId, gate);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (gates.get(callId) === gate) gates.delete(callId);
          }),
        );
        return Stream.concat(Stream.make({ ready: true }), Stream.fromEffect(gate.broken));
      }),
    ).pipe(
      Stream.tapError((error) => Effect.logWarning("voice gate down", { callId, error })),
      Stream.catch(() => Stream.make({ ready: false })),
      Stream.repeat(Schedule.spaced("5 seconds")),
    );

  const ask = Effect.fn("VoiceGates.ask")(function* (input: VoiceGateAskInput) {
    const gate = gates.get(input.callId);
    if (gate === undefined) return yield* new VoiceGateError({ message: "No gate for this call." });
    const answer = yield* gate.ask(voiceGateQuestion(input));
    yield* Effect.logInfo("voice gate", { ...input, ...answer });
    const verdict = /^\W*(stop|go)\b/i.exec(answer.text)?.[1]?.toLowerCase();
    if (verdict === "stop" || verdict === "go") return { verdict } as const;
    return yield* new VoiceGateError({ message: `Answered "${answer.text}".` });
  });

  return { open, ask };
});
