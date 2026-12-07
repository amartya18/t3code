import type { OrchestrationV2RunStatus } from "@t3tools/contracts";

import { hasWords } from "./endCall";
import { isTurnOpen, takeLine } from "./endOfTurn";
import type { Call, VoiceRun } from "./voiceSpeech";
import { cutReplies, stopSpeaking, takeVoiceNote } from "./voiceSpeechReplies";

export interface Line {
  readonly text: string;
  readonly messageId: string;
}

export type Pending = Line & { readonly kind: "sent" | "recalled" };

export interface Stop {
  readonly messageId: string;
  readonly askedIn: OrchestrationV2RunStatus | null;
}

const NO_LINE: Line = { text: "", messageId: "" };

const HELLO = /^(?:(?:hello|halo|hi|hey|yes|yeah|ya)\b\W*)+$/i;

const OPEN_RUN: ReadonlySet<OrchestrationV2RunStatus> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

export function isOpen(run: VoiceRun | undefined): boolean {
  return run !== undefined && OPEN_RUN.has(run.status);
}

export function runOf(state: Call["state"], messageId: string): VoiceRun | undefined {
  return state.runs.find((run) => run.userMessageId === messageId);
}

export function canRecall(state: Call["state"]): boolean {
  return state.pending?.kind === "sent" && !isTurnOpen(state);
}

export function sendLine(call: Call) {
  const { state, effects } = call;
  const heard = takeLine(call);
  if (isTurnOpen(state)) return;
  const recalled = state.pending?.kind === "recalled" ? state.pending : NO_LINE;
  const text = `${recalled.text} ${heard?.text ?? ""}`.trim();
  if (text === "") return;
  if (state.opener !== null && HELLO.test(text)) {
    state.asides = [...state.asides, text];
    return;
  }
  const line = { text, messageId: heard?.messageId ?? `${recalled.messageId}:again` };
  cutReplies(call, state.replies, false);
  const note = takeVoiceNote(call, runOf(state, recalled.messageId));
  state.own = line;
  state.late = null;
  state.pending = { kind: "sent", ...line };
  effects.push({ type: "send", ...line, text: note === null ? text : `${note}\n\n${text}` });
}

export function recall(call: Call, line: Pending) {
  const { state } = call;
  stopSpeaking(call);
  state.pending = { ...line, kind: "recalled" };
  state.stopped = [...state.stopped, { messageId: line.messageId, askedIn: null }];
}

export function stopRuns(call: Call) {
  const { state, effects } = call;
  state.stopped = state.stopped.map((stop) => {
    const run = runOf(state, stop.messageId);
    if (run === undefined) return stop;
    cutReplies(
      call,
      state.replies.filter((reply) => reply.runId === run.id),
      true,
    );
    if (!isOpen(run) || stop.askedIn === run.status) return stop;
    effects.push({ type: "stopRun", runId: run.id, queued: run.status === "queued" });
    return { ...stop, askedIn: run.status };
  });
}

export function settlePending({ state }: Call) {
  const { pending } = state;
  if (pending?.kind !== "sent") return;
  const run = runOf(state, pending.messageId);
  if (run === undefined || isOpen(run)) return;
  const answer = state.replies.filter((reply) => reply.runId === run.id && hasWords(reply.text));
  const unheard = answer.every((reply) => {
    const playback = state.playback.get(reply.id);
    return playback === undefined || (playback.kind === "playing" && playback.started === 0);
  });
  if (answer.length === 0 || !unheard) state.pending = null;
}

export function holdsSends(state: Call["state"]): boolean {
  return (
    state.interrupt?.over === "thinking" ||
    state.stopped.some((stop) => isOpen(runOf(state, stop.messageId)))
  );
}
