import { withoutEndCall } from "./endCall";
import { isTurnOpen } from "./endOfTurn";
import { nextSpeechChunks, speechChunks } from "./speakable";
import { bargeIn, enqueue, isSpeaking, type SpeechItem } from "./speechQueue";
import { voiceNote } from "./voiceNote";
import type {
  AgentReply,
  ReplyShown,
  VoiceRun,
  VoiceSpeechEffect,
  VoiceSpeechEvent,
  VoiceSpeechState,
  VoiceSpeechStep,
} from "./voiceSpeech";
import { stay } from "./voiceSpeechStep";

export const WHOLE: ReplyShown = { kind: "whole" };

export interface ReplyProgress {
  readonly spoken: number;
  readonly played: number;
  readonly revision: number;
  readonly done: boolean;
}

export const STOP_FADE_MS = 80;

export function speakNotices(state: VoiceSpeechState): VoiceSpeechStep {
  if (state.notices.length === 0 || state.engine.kind !== "listening" || isTurnOpen(state.turn)) {
    return stay(state);
  }
  let queue = state.queue;
  const effects: VoiceSpeechEffect[] = [];
  for (const notice of state.notices) {
    const step = enqueue(queue, { ...notice, source: "front", revision: queue.revision });
    queue = step.queue;
    for (const item of step.speak) effects.push({ type: "speak", id: item.id, text: item.text });
  }
  return { state: { ...state, queue, notices: [] }, effects };
}

export function showUnheard(state: VoiceSpeechState): VoiceSpeechState {
  let shown = state.shown;
  for (const [id, progress] of state.progress) {
    const stale = progress.revision < state.queue.revision && !allPlayed(progress);
    if (stale && shown.get(id)?.kind !== "cut") {
      shown = new Map(shown).set(id, { kind: "cut", heard: progress.played });
    }
  }
  return shown === state.shown ? state : { ...state, shown };
}

export function showAll(state: VoiceSpeechState): VoiceSpeechState {
  const hidden = state.replies.filter((reply) => {
    const kind = state.shown.get(reply.id)?.kind;
    return kind !== "whole" && kind !== "cut";
  });
  if (hidden.length === 0) return state;
  const shown = new Map(state.shown);
  for (const reply of hidden) shown.set(reply.id, WHOLE);
  return { ...state, shown };
}

export function stopSpeaking(state: VoiceSpeechState, fadeMs: number): VoiceSpeechStep {
  return {
    state: { ...state, queue: bargeIn(state.queue).queue, interrupt: null },
    effects: [{ type: "stopSpeech", fadeMs }],
  };
}

export function takeVoiceNote(
  state: VoiceSpeechState,
  stopped?: Pick<VoiceRun, "tools" | "held">,
): {
  readonly state: VoiceSpeechState;
  readonly note: string | null;
} {
  const cuts = state.replies.flatMap((reply) => {
    const shown = state.shown.get(reply.id);
    return shown?.kind === "cut" && !state.reported.has(reply.id)
      ? [{ id: reply.id, text: reply.text, heard: shown.heard }]
      : [];
  });
  const note = voiceNote(cuts, state.asides, stopped?.tools, stopped?.held);
  if (note === null) return { state, note };
  return {
    state: {
      ...state,
      asides: [],
      reported: new Set([...state.reported, ...cuts.map((cut) => cut.id)]),
    },
    note,
  };
}

export function markUnheard(
  state: VoiceSpeechState,
  replies: ReadonlyArray<AgentReply>,
): VoiceSpeechState {
  let progress = state.progress;
  let shown = state.shown;
  for (const reply of replies) {
    const known = progress.get(reply.id);
    if (known?.done === true || !/\w/.test(withoutEndCall(reply.text))) continue;
    const played = known?.played ?? 0;
    progress = new Map(progress).set(reply.id, {
      spoken: known?.spoken ?? 0,
      played,
      revision: known?.revision ?? state.queue.revision,
      done: true,
    });
    shown = new Map(shown).set(reply.id, { kind: "cut", heard: played });
  }
  return progress === state.progress ? state : { ...state, progress, shown };
}

export function onSpeakFailed(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "speakFailed" }>,
): VoiceSpeechStep {
  const replyId = replyOf(event.id);
  const log: VoiceSpeechEffect = {
    type: "log",
    line: `[voice] couldn't play ${event.id} (${event.code}); showing the reply as text`,
  };
  const progress = state.progress.get(replyId);
  if (progress === undefined || state.shown.get(replyId)?.kind === "cut") {
    return { state, effects: [log] };
  }
  return {
    state: {
      ...state,
      shown: new Map(state.shown).set(replyId, { kind: "cut", heard: progress.played }),
    },
    effects: [log],
  };
}

export function reveal(
  state: VoiceSpeechState,
  item: SpeechItem,
  playback: "started" | "finished" | "stopped",
): VoiceSpeechState {
  const replyId = replyOf(item.id);
  const progress = state.progress.get(replyId);
  if (progress === undefined || playback === "stopped") return state;
  if (playback === "started") {
    const shown = state.shown.get(replyId);
    if (shown !== undefined && shown.kind !== "spoken") return state;
    const text = shown === undefined ? item.text : `${shown.text} ${item.text}`;
    return { ...state, shown: new Map(state.shown).set(replyId, { kind: "spoken", text }) };
  }
  const played = { ...progress, played: progress.played + 1 };
  return {
    ...state,
    progress: new Map(state.progress).set(replyId, played),
    shown: allPlayed(played) ? new Map(state.shown).set(replyId, WHOLE) : state.shown,
  };
}

export function allPlayed(progress: ReplyProgress): boolean {
  return progress.done && progress.played === progress.spoken;
}

export function speakReplies(state: VoiceSpeechState): VoiceSpeechStep {
  const held = state.interrupt !== null && !isSpeaking(state.queue);
  if (state.engine.kind !== "listening" || isTurnOpen(state.turn) || held) return stay(state);
  let queue = state.queue;
  let progress = state.progress;
  let shown = state.shown;
  const effects: VoiceSpeechEffect[] = [];
  for (const reply of state.replies) {
    const known = progress.get(reply.id);
    if (known?.done === true) continue;
    const spoken = known?.spoken ?? 0;
    const words = withoutEndCall(reply.text);
    const chunks = reply.streaming
      ? nextSpeechChunks(words, spoken)
      : speechChunks(words).slice(spoken);
    if (chunks.length === 0 && reply.streaming) continue;
    const revision = known?.revision ?? queue.revision;
    chunks.forEach((text, index) => {
      const step = enqueue(queue, {
        id: chunkId(reply.id, spoken + index),
        text,
        source: "front",
        revision,
      });
      queue = step.queue;
      for (const item of step.speak) effects.push({ type: "speak", id: item.id, text: item.text });
    });
    const next = {
      spoken: spoken + chunks.length,
      played: known?.played ?? 0,
      revision,
      done: !reply.streaming,
    };
    progress = new Map(progress).set(reply.id, next);
    if (allPlayed(next)) shown = new Map(shown).set(reply.id, WHOLE);
  }
  if (progress === state.progress) return stay(state);
  const restore = effects.length > 0 && state.volume !== 1 && state.interrupt === null;
  return {
    state: { ...state, queue, progress, shown, volume: restore ? 1 : state.volume },
    effects: restore ? [{ type: "duck", level: 1 }, ...effects] : effects,
  };
}

function chunkId(replyId: string, chunk: number): string {
  return `${replyId}:${chunk}`;
}

export function replyOf(id: string): string {
  return id.slice(0, id.lastIndexOf(":"));
}
