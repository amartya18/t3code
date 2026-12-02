/**
 * Fork: the voice call's barge-in gate. One warm Claude session per call, held open by the
 * phone's `voiceGate.open` subscription, so a hang-up or a dropped socket ends it.
 */
import {
  DEFAULT_VOICE_GATE_MODEL,
  ProviderInstanceId,
  type VoiceGateAskInput,
  VoiceGateError,
  type VoiceGateOpenInput,
  type VoiceGateStatus,
} from "@t3tools/contracts";
import type { ProviderVoiceGate } from "@t3tools/provider-core/server/driver";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";

const GATE_INSTANCE = ProviderInstanceId.make("claudeAgent");
const REOPEN_AFTER = "5 seconds";

const VOICE_GATE_PROMPT = `You gate barge-ins for a voice assistant. While the assistant was talking aloud, the phone's mic picked up words, and its voice is ducked. You see the last few seconds the assistant said and the words the mic heard so far. The mic text may be only the first word or two of what the user is saying.

Answer "go" (keep talking) when the words take nothing from the assistant: a lone listening sound or acknowledgement with nothing after it, said while the assistant is mid-explanation; or the mic hearing the assistant's own voice, such as words that repeat or garble what it just said.
Answer "stop" (the user is taking the turn) for anything else: a question, an objection or correction, an answer to something the assistant asked, a request to wait or stop, or the opening words of a new sentence, even if it is cut off after a word or two.

You may also see how loud the mic was while it heard the words, against the user's usual peak when talking to the assistant. Sound far quieter than usual may be the assistant's own echo, a mutter to someone else, or noise the transcriber turned into words.

You may also be told the assistant's line ends the call. Then "go" lets it finish and hang up, and "stop" keeps the call open: judge which the user wants.

Output exactly one word, stop or go, and nothing else.`;

export function voiceGateQuestion(
  input: Pick<VoiceGateAskInput, "heard" | "agentSaid" | "micLevel" | "speakingPeak" | "endsCall">,
): string {
  const lines = [
    `Assistant was saying: "${input.agentSaid}"`,
    ...(input.endsCall === true ? ["This line ends the call once it has played."] : []),
    `Mic heard so far: "${input.heard}"`,
  ];
  if (input.micLevel !== null && input.speakingPeak != null && input.speakingPeak > 0) {
    const share = Math.round((input.micLevel.peak / input.speakingPeak) * 100);
    lines.push(`Loudness: these words peaked at ${share}% of the user's usual peak.`);
  }
  return lines.join("\n");
}

export function readVerdict(text: string): "stop" | "go" | null {
  const match = /^\W*(stop|go)\b/i.exec(text.trim());
  return match === null ? null : (match[1]!.toLowerCase() as "stop" | "go");
}

/** Gates for one connection's calls; a call can only ask the gate its own subscription opened. */
export const makeVoiceGates = Effect.fn("VoiceGates.make")(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const gates = new Map<string, ProviderVoiceGate>();

  /** One gate until it breaks, then a fresh one, for as long as the call subscribes. */
  const open = (input: VoiceGateOpenInput): Stream.Stream<VoiceGateStatus, VoiceGateError> =>
    openOnce(input).pipe(
      Stream.catch(() => Stream.make({ ready: false })),
      Stream.repeat(Schedule.spaced(REOPEN_AFTER)),
    );

  const openOnce = (input: VoiceGateOpenInput): Stream.Stream<VoiceGateStatus, VoiceGateError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const instance = yield* registry.getInstance(GATE_INSTANCE);
        if (instance?.openVoiceGate === undefined) {
          return yield* new VoiceGateError({
            reason: "notReady",
            message: "This server has no Claude instance for the voice gate.",
          });
        }
        const model = input.model ?? DEFAULT_VOICE_GATE_MODEL;
        const startedAt = yield* Clock.currentTimeMillis;
        const gate = yield* instance.openVoiceGate({
          model,
          systemPrompt: VOICE_GATE_PROMPT,
        });
        gates.set(input.callId, gate);
        yield* Effect.addFinalizer(() =>
          Effect.suspend(() => {
            if (gates.get(input.callId) === gate) gates.delete(input.callId);
            return Effect.logInfo("voice gate closed", { callId: input.callId });
          }),
        );
        yield* Effect.logInfo("voice gate ready", {
          callId: input.callId,
          model,
          warmMs: (yield* Clock.currentTimeMillis) - startedAt,
        });
        return Stream.concat(
          Stream.make({ ready: true }),
          Stream.fromEffect(
            gate.closed.pipe(
              Effect.andThen(Effect.logWarning("voice gate broke", { callId: input.callId })),
              Effect.as({ ready: false }),
            ),
          ),
        );
      }).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("voice gate failed to open", { callId: input.callId, error }),
        ),
      ),
    );

  const ask = Effect.fn("VoiceGates.ask")(function* (input: VoiceGateAskInput) {
    const gate = gates.get(input.callId);
    if (gate === undefined) {
      return yield* new VoiceGateError({ reason: "notReady", message: "No gate for this call." });
    }
    const answer = yield* gate.ask(voiceGateQuestion(input));
    const verdict = readVerdict(answer.text);
    yield* Effect.logInfo("voice gate", {
      callId: input.callId,
      heard: input.heard,
      agentSaid: input.agentSaid,
      micLevel: input.micLevel,
      speakingPeak: input.speakingPeak,
      endsCall: input.endsCall,
      answer: answer.text,
      verdict,
      modelMs: answer.modelMs,
      thinking: answer.thinking,
    });
    if (verdict === null) {
      return yield* new VoiceGateError({
        reason: "unclear",
        message: `Answered "${answer.text}".`,
      });
    }
    return { verdict, modelMs: answer.modelMs };
  });

  return { open, ask };
});
