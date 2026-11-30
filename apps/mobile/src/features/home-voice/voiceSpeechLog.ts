import type { TurnConfig, TurnEffect } from "./endOfTurn";

interface Log {
  readonly type: "log";
  readonly line: string;
}

/** One turn's milestones, logged from the end of his speech. */
export interface TurnTiming {
  readonly turn: number;
  readonly speechEndMs: number;
  readonly decidedMs: number;
  readonly probability: number | null;
  readonly waited: boolean;
  readonly transcribedMs: number | null;
  readonly sentMs: number | null;
  /** Replies already in the thread when the message was sent; the next new one answers it. */
  readonly repliesBefore: ReadonlySet<string> | null;
  readonly replyId: string | null;
  readonly firstTextMs: number | null;
  readonly fillersPassed: number;
  readonly fillerAtMs: number | null;
}

export function interruptLog(
  interrupt: { readonly heardAtMs: number },
  output: string | null,
  outcome: "stop" | "no words" | "end",
  atMs: number,
  config: TurnConfig,
): Log {
  const onsetMs = interrupt.heardAtMs - config.vad.minSpeechMs;
  const after = (ms: number) => `+${Math.round(ms - onsetMs)}ms`;
  return {
    type: "log",
    line: `[voice] interrupt from speech onset: duck ${after(interrupt.heardAtMs)}, ${outcome} ${after(atMs)}, on ${output ?? "unknown"}`,
  };
}

export function scoreLine(effect: Extract<TurnEffect, { type: "score" }>): string {
  const score = `[voice] turn ${effect.turn} Smart Turn ${effect.probability.toFixed(2)}`;
  return effect.silenceMs === null
    ? `${score} came after the pause ended: ignore`
    : `${score} after ${(effect.silenceMs / 1000).toFixed(1)} s silence: ${effect.decision}`;
}

/** `firstAudioMs` is null when the reply never played, and "no words" when the turn had none. */
export function timingLog(timing: TurnTiming, firstAudioMs: number | null | "no words"): Log {
  const after = (atMs: number | null) =>
    atMs === null ? "-" : `+${Math.round(atMs - timing.speechEndMs)}ms`;
  const score = timing.probability === null ? "no score" : timing.probability.toFixed(2);
  const smartTurn = `Smart Turn ${score}${timing.waited ? ", waited" : ""}`;
  const replied =
    firstAudioMs === "no words"
      ? firstAudioMs
      : `sent ${after(timing.sentMs)}, first text ${after(timing.firstTextMs)}, ` +
        `first audio ${after(firstAudioMs)}`;
  return {
    type: "log",
    line:
      `[voice] turn ${timing.turn} from speech end: decided ${after(timing.decidedMs)} ` +
      `(${smartTurn}), transcribed ${after(timing.transcribedMs)}, ${replied}`,
  };
}
