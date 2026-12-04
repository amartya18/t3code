import type { OrchestrationV2RunStatus } from "@t3tools/contracts";

import { withoutEndCall } from "./endCall";
import { hasLiveTurn, isTurnOpen, stepTurn, type TurnEffect, type TurnEvent } from "./endOfTurn";
import { isSpeaking } from "./speechQueue";
import type {
  OwnLine,
  VoiceRun,
  VoiceSpeechConfig,
  VoiceSpeechEffect,
  VoiceSpeechEvent,
  VoiceSpeechState,
  VoiceSpeechStep,
} from "./voiceSpeech";
import { scoreLine, timingLog } from "./voiceSpeechLog";
import {
  markUnheard,
  speakReplies,
  STOP_FADE_MS,
  stopSpeaking,
  takeVoiceNote,
} from "./voiceSpeechReplies";
import { andThen, stay } from "./voiceSpeechStep";

export type Pending = { readonly kind: "sent" | "playing" | "recalled" } & OwnLine;

export interface Stop {
  readonly messageId: string;
  readonly asked: {
    readonly status: OrchestrationV2RunStatus;
    readonly atMs: number;
    readonly refused: boolean;
    readonly count: number;
  } | null;
}

const STOP_RETRY_MS = 500;

const MAX_STOP_ASKS = 8;

export function syncHold(step: VoiceSpeechStep, before: VoiceSpeechState): VoiceSpeechStep {
  const { state } = step;
  const held = sendsHeld(state);
  const began = state.interrupt?.hold === true && before.interrupt?.hold !== true;
  const regained = held && state.gate && !before.gate;
  if (held === sendsHeld(before) && !began && !regained) return step;
  return {
    state,
    effects: [
      ...step.effects,
      { type: "holdSends", held },
      { type: "log", line: `[voice] ${held ? "holding" : "released"} the agent's sends to Home` },
    ],
  };
}

function sendsHeld(state: VoiceSpeechState): boolean {
  return (
    state.interrupt?.hold === true || state.stopped.some((stop) => runOpen(state, stop.messageId))
  );
}

export function withTurn(
  state: VoiceSpeechState,
  event: TurnEvent,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const step = stepTurn(state.turn, event, config);
  if (step.state === state.turn && step.effects.length === 0) return stay(state);
  let result: VoiceSpeechStep = { state: { ...state, turn: step.state }, effects: [] };
  for (const effect of step.effects) {
    result = andThen(result, (next) => onTurnEffect(next, effect, event.atMs, config));
  }
  return isTurnOpen(state.turn) && !isTurnOpen(result.state.turn)
    ? andThen(result, speakReplies)
    : result;
}

function onTurnEffect(
  state: VoiceSpeechState,
  effect: TurnEffect,
  atMs: number,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  switch (effect.type) {
    case "scoreTurn":
    case "transcribe":
      return { state, effects: [effect] };
    case "score":
      return { state, effects: [{ type: "log", line: scoreLine(effect) }] };
    case "decided":
      return {
        state: {
          ...state,
          timing: {
            turn: effect.turn,
            speechEndMs: effect.endedAtMs - config.vad.minSilenceMs,
            decidedMs: atMs,
            probability: effect.probability,
            waited: effect.waited,
            transcribedMs: null,
            sentMs: null,
            repliesBefore: null,
            replyId: null,
            firstTextMs: null,
          },
        },
        effects: state.timing === null ? [] : [timingLog(state.timing, null)],
      };
    case "heard": {
      const timing =
        state.timing?.turn === effect.turn
          ? { ...state.timing, transcribedMs: atMs }
          : state.timing;
      const recalled = state.pending?.kind === "recalled" ? state.pending : null;
      const text = [recalled?.text ?? "", effect.text].filter((part) => part !== "").join(" ");
      if (text === "") {
        const unheard = timing !== null && timing.turn === effect.turn;
        return {
          state: { ...state, timing: unheard ? null : timing },
          effects: unheard ? [timingLog(timing, "no words")] : [],
        };
      }
      if (hasLiveTurn(state.turn)) {
        const messageId = recalled?.messageId ?? effect.messageId;
        return {
          state: { ...state, timing, pending: { kind: "recalled", text, messageId } },
          effects: [
            { type: "log", line: "[voice] Amar went on before his line went out: held it" },
          ],
        };
      }
      return sendLine(
        { ...state, timing },
        { text, messageId: effect.messageId },
        recalled,
        effect.text === "" ? ", alone: no new words" : " with his new words",
      );
    }
  }
}

function sendLine(
  state: VoiceSpeechState,
  line: OwnLine,
  recalled: OwnLine | null,
  how: string,
): VoiceSpeechStep {
  const run = recalled === null ? undefined : runOf(state, recalled.messageId);
  const { state: told, note } = takeVoiceNote(markUnheard(state, state.replies), run);
  return {
    state: {
      ...told,
      own: line,
      pending: { kind: "sent", ...line },
    },
    effects: [
      {
        type: "send",
        text: note === null ? line.text : `${note}\n\n${line.text}`,
        messageId: line.messageId,
      },
      ...(recalled === null
        ? []
        : [{ type: "log", line: `[voice] recalled line goes out again${how}` } as const]),
    ],
  };
}

export function resendStranded(step: VoiceSpeechStep): VoiceSpeechStep {
  const { pending, turn } = step.state;
  if (pending?.kind !== "recalled" || isTurnOpen(turn)) return step;
  return andThen(step, (state) =>
    sendLine(
      state,
      { text: pending.text, messageId: `${pending.messageId}:again` },
      pending,
      ", alone: his turn was dropped",
    ),
  );
}

export function onSent(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "sent" }>,
): VoiceSpeechStep {
  const failed = !event.ok && state.own?.messageId === event.messageId;
  const next = {
    ...state,
    own: failed ? null : state.own,
    pending: !event.ok && state.pending?.messageId === event.messageId ? null : state.pending,
    timing:
      state.timing === null
        ? null
        : {
            ...state.timing,
            sentMs: event.atMs,
            repliesBefore: new Set(state.replies.map((reply) => reply.id)),
          },
  };
  return event.ok
    ? stay(next)
    : { state: next, effects: [{ type: "log", line: "[voice] could not queue a line" }] };
}

export function holdable(state: VoiceSpeechState, config: VoiceSpeechConfig): boolean {
  if (isTurnOpen(state.turn)) return false;
  const { pending } = state;
  if (pending?.kind === "sent") return true;
  return pending?.kind === "playing" && (config.voiceBargeIn || !isSpeaking(state.queue));
}

export function recall(state: VoiceSpeechState, line: Pending, atMs: number): VoiceSpeechStep {
  const quiet = isSpeaking(state.queue) ? stopSpeaking(state, STOP_FADE_MS) : stay(state);
  const when =
    line.kind === "playing" ? "while the agent's run was still going" : "before the reply played";
  return andThen(quiet, (next) =>
    andThen(
      {
        state: dropStoppedReplies({
          ...next,
          pending: { kind: "recalled", text: line.text, messageId: line.messageId },
          stopped: [...next.stopped, { messageId: line.messageId, asked: null }],
        }),
        effects: [{ type: "log", line: `[voice] Amar went on ${when}: recalled his line` }],
      },
      (recalled) => stopRuns(recalled, atMs),
    ),
  );
}

export function stopRuns(state: VoiceSpeechState, atMs: number): VoiceSpeechStep {
  const effects: VoiceSpeechEffect[] = [];
  const stopped = state.stopped.map((stop) => {
    const run = runOf(state, stop.messageId);
    if (run === undefined || !OPEN_RUN.has(run.status)) return stop;
    const count = stop.asked?.status === run.status ? stop.asked.count + 1 : 1;
    if (count > 1 && !retryDue(stop, atMs)) return stop;
    const again = count === 1 ? "" : `, ask ${count} of ${MAX_STOP_ASKS}`;
    effects.push(
      { type: "stopRun", runId: run.id, queued: run.status === "queued" },
      { type: "log", line: `[voice] stopping the recalled line's run (${run.status}${again})` },
    );
    return { ...stop, asked: { status: run.status, atMs, refused: false, count } };
  });
  return effects.length === 0 ? stay(state) : { state: { ...state, stopped }, effects };
}

export function onStopAnswered(
  state: VoiceSpeechState,
  runId: string,
  accepted: boolean,
): VoiceSpeechState {
  const stopped = state.stopped.map((stop) =>
    stop.asked === null || runOf(state, stop.messageId)?.id !== runId
      ? stop
      : { ...stop, asked: { ...stop.asked, refused: !accepted } },
  );
  return { ...state, stopped };
}

function retryDue(stop: Stop, atMs: number): boolean {
  return (
    stop.asked?.refused === true &&
    stop.asked.count < MAX_STOP_ASKS &&
    atMs - stop.asked.atMs >= STOP_RETRY_MS
  );
}

export function awaitingRetry(state: VoiceSpeechState, stop: Stop): boolean {
  return (
    stop.asked?.refused === true &&
    stop.asked.count < MAX_STOP_ASKS &&
    runOpen(state, stop.messageId)
  );
}

const OPEN_RUN: ReadonlySet<OrchestrationV2RunStatus> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

export function settlePending(state: VoiceSpeechState): VoiceSpeechState {
  const { pending } = state;
  if (pending === null || pending.kind === "recalled") return state;
  if (pending.kind === "playing")
    return runOpen(state, pending.messageId) ? state : { ...state, pending: null };
  const run = runOf(state, pending.messageId);
  if (run === undefined || OPEN_RUN.has(run.status)) return state;
  const spoke = state.replies.some(
    (reply) => reply.runId === run.id && /\w/.test(withoutEndCall(reply.text)),
  );
  return spoke ? state : { ...state, pending: null };
}

export function runOpen(state: VoiceSpeechState, messageId: string): boolean {
  const run = runOf(state, messageId);
  return run !== undefined && OPEN_RUN.has(run.status);
}

export function dropStoppedReplies(state: VoiceSpeechState): VoiceSpeechState {
  const runIds = new Set(state.stopped.flatMap((stop) => runOf(state, stop.messageId)?.id ?? []));
  const dropped = state.replies.filter(
    (reply) =>
      reply.runId !== null &&
      runIds.has(reply.runId) &&
      !state.reported.has(reply.id) &&
      /\w/.test(withoutEndCall(reply.text)),
  );
  if (dropped.length === 0) return state;
  return {
    ...markUnheard(state, dropped),
    reported: new Set([...state.reported, ...dropped.map((reply) => reply.id)]),
  };
}

function runOf(state: VoiceSpeechState, messageId: string): VoiceRun | undefined {
  return state.runs.find((run) => run.userMessageId === messageId);
}
