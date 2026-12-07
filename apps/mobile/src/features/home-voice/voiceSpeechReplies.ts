import { endsCall, hasWords, withoutEndCall } from "./endCall";
import { isTurnOpen } from "./endOfTurn";
import { nextSpeechChunks, speechChunks } from "./speakable";
import { voiceNote } from "./voiceNote";
import type { AgentReply, Call, VoiceRun } from "./voiceSpeech";

export interface SpeechItem {
  readonly id: string;
  readonly text: string;
}

export type ReplyPlayback =
  | {
      readonly kind: "playing";
      readonly queued: number;
      readonly started: number;
      readonly played: number;
      readonly complete: boolean;
    }
  | { readonly kind: "whole" }
  | { readonly kind: "cut"; readonly heard: number; readonly reported: boolean };

type Playing = Extract<ReplyPlayback, { kind: "playing" }>;

const UNPLAYED: Playing = { kind: "playing", queued: 0, started: 0, played: 0, complete: false };
const STOP_FADE_MS = 80;

const LOOKAHEAD = 3;

const LOST_SPEECH_MS = 30_000;

export const EMPTY_QUEUE: Call["state"]["queue"] = { sent: [], waiting: [], stillSinceMs: null };

export function isSpeaking(state: Call["state"]): boolean {
  return state.queue.sent.length > 0;
}

export function say(call: Call, items: ReadonlyArray<SpeechItem>) {
  const { state, effects } = call;
  const waiting = [...state.queue.waiting, ...items];
  const next = waiting.splice(0, Math.max(0, LOOKAHEAD - state.queue.sent.length));
  for (const item of next) effects.push({ type: "speak", ...item });
  state.queue = { sent: [...state.queue.sent, ...next], waiting, stillSinceMs: null };
}

export function speakReplies(call: Call) {
  const { state } = call;
  const judging = state.interrupt !== null && !isSpeaking(state);
  if (state.engine.kind !== "listening" || isTurnOpen(state) || judging) return;
  if (state.opener !== null) {
    say(call, chunkItems("opener", speechChunks(state.opener), 0));
    state.opener = null;
  }
  for (const reply of state.replies) {
    const playback = state.playback.get(reply.id) ?? UNPLAYED;
    if (playback.kind === "playing" && !playback.complete) speakMore(call, reply, playback);
  }
}

function speakMore(call: Call, { id, text, streaming }: AgentReply, playback: Playing) {
  const words = withoutEndCall(text);
  const chunks = streaming
    ? nextSpeechChunks(words, playback.queued)
    : speechChunks(words).slice(playback.queued);
  if (chunks.length === 0 && streaming) return;
  const queued = playback.queued + chunks.length;
  setPlayback(call, id, { ...playback, queued, complete: !streaming });
  say(call, chunkItems(id, chunks, playback.queued));
}

function chunkItems(id: string, chunks: ReadonlyArray<string>, from: number) {
  return chunks.map((text, index) => ({ id: `${id}:${from + index}`, text }));
}

export function goodbyeReply(state: Call["state"]): string | null {
  const newest = state.replies.at(-1);
  if (newest === undefined || newest.streaming || !endsCall(newest.text)) return null;
  return isTurnOpen(state) || state.own !== null ? null : newest.id;
}

export function onPlayback(
  call: Call,
  id: string,
  playbackState: "started" | "finished" | "stopped",
): boolean {
  const { state } = call;
  if (!state.queue.sent.some((item) => item.id === id)) return false;
  const replyId = replyOf(id);
  const playback = state.playback.get(replyId);
  if (playback?.kind === "playing") {
    const { started, played } = playback;
    if (playbackState === "started") {
      setPlayback(call, replyId, { ...playback, started: started + 1 });
      // A route change or a failed sentence stops one chunk; a reply still being written goes on.
    } else if (playbackState === "finished" || !playback.complete) {
      setPlayback(call, replyId, { ...playback, played: played + 1 });
    } else {
      setPlayback(call, replyId, { kind: "cut", heard: played, reported: false });
    }
  }
  if (playbackState === "started") return false;
  state.queue = { ...state.queue, sent: state.queue.sent.filter((item) => item.id !== id) };
  say(call, []);
  return !isSpeaking(state);
}

export function stopSpeaking(call: Call, fadeMs = STOP_FADE_MS) {
  const { state, effects } = call;
  if (!isSpeaking(state)) return;
  for (const [id, playback] of state.playback) {
    if (playback.kind === "playing") {
      setPlayback(call, id, { kind: "cut", heard: playback.played, reported: false });
    }
  }
  state.queue = EMPTY_QUEUE;
  effects.push({ type: "stopSpeech", fadeMs });
}

export function dropLostSpeech(call: Call, atMs: number): boolean {
  const { state } = call;
  const { stillSinceMs } = state.queue;
  if (!isSpeaking(state)) return false;
  if (stillSinceMs === null) state.queue = { ...state.queue, stillSinceMs: atMs };
  if (stillSinceMs === null || atMs - stillSinceMs < LOST_SPEECH_MS) return false;
  stopSpeaking(call, 0);
  return true;
}

export function cutReplies(call: Call, replies: ReadonlyArray<AgentReply>, reported: boolean) {
  for (const { id, text } of replies) {
    const playback = call.state.playback.get(id) ?? UNPLAYED;
    if (!hasWords(text) || playback.kind === "whole") continue;
    if (playback.kind === "cut") {
      if (reported && !playback.reported) setPlayback(call, id, { ...playback, reported });
    } else if (!playback.complete) {
      setPlayback(call, id, { kind: "cut", heard: playback.played, reported });
    }
  }
}

export function takeVoiceNote(
  call: Call,
  stopped: Pick<VoiceRun, "tools" | "held"> = { tools: [], held: [] },
): string | null {
  const { state } = call;
  const cuts = state.replies.flatMap((reply) => {
    const playback = state.playback.get(reply.id);
    if (playback?.kind !== "cut" || playback.reported) return [];
    setPlayback(call, reply.id, { ...playback, reported: true });
    return [{ text: reply.text, heard: playback.heard }];
  });
  const note = voiceNote(cuts, state.asides, stopped);
  state.asides = [];
  return note;
}

export function replyOf(itemId: string): string {
  return itemId.slice(0, itemId.lastIndexOf(":"));
}

function setPlayback({ state }: Call, replyId: string, playback: ReplyPlayback) {
  const whole =
    playback.kind === "playing" && playback.complete && playback.played === playback.queued;
  state.playback = new Map(state.playback).set(replyId, whole ? { kind: "whole" } : playback);
}
