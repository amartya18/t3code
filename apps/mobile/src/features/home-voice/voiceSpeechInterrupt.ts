import { onVad, PRE_ROLL_MS, type VadEvent } from "./endOfTurn";
import { withoutEndCall } from "./endCall";
import { speechChunks } from "./speakable";
import type { Call } from "./voiceSpeech";
import { canRecall, recall } from "./voiceSpeechLine";
import { goodbyeReply, isSpeaking, replyOf, stopSpeaking } from "./voiceSpeechReplies";

export interface Interrupt {
  readonly over: "reply" | "thinking";
  readonly started: VadEvent;
  readonly latest: VadEvent;
  readonly probeToMs: number | null;
  readonly heard: string;
  readonly ask: { readonly id: string; readonly heard: string } | null;
  readonly passed: string | null;
}

export const DUCK_LEVEL = 0.25;
const CONFIRM_MS = 250;
const THINKING_CAP_MS = 3_000;
const AGENT_SAID_WORDS = 25;

export function onVoice(call: Call, event: VadEvent) {
  const { state } = call;
  const { interrupt } = state;
  const thinking = canRecall(state);
  if (interrupt === null && !thinking && !isSpeaking(state)) return onVad(call, event);
  if (interrupt === null) {
    if (!event.speaking) return;
    state.interrupt = {
      over: thinking ? "thinking" : "reply",
      started: event,
      latest: event,
      probeToMs: null,
      heard: "",
      ask: null,
      passed: null,
    };
  } else if (event.speaking !== interrupt.latest.speaking) {
    state.interrupt = { ...interrupt, latest: event, probeToMs: null };
    if (!event.speaking) probe(call, state.interrupt, event.speechMs);
  }
}

export function onInterruptTick(call: Call, atMs: number) {
  const { interrupt } = call.state;
  if (interrupt === null) return;
  const { over, started, latest, probeToMs, ask } = interrupt;
  if (over === "thinking" && ask === null && atMs - started.atMs >= THINKING_CAP_MS) {
    if (hasNewWords(interrupt)) takeTheFloor(call, interrupt);
    else handOver(call, interrupt);
    return;
  }
  const onForMs = atMs - latest.atMs;
  if (latest.speaking && probeToMs === null && onForMs >= CONFIRM_MS) {
    probe(call, interrupt, latest.speechMs + call.config.vad.minSpeechMs + onForMs);
  }
}

function probe({ state, effects }: Call, interrupt: Interrupt, toMs: number) {
  const { speechMs } = interrupt.started;
  state.interrupt = { ...interrupt, probeToMs: toMs };
  effects.push({ type: "probe", fromMs: speechMs - PRE_ROLL_MS, toMs, speechMs });
}

export function onProbed(call: Call, speechMs: number, toMs: number, text: string) {
  const { interrupt } = call.state;
  if (interrupt?.started.speechMs !== speechMs || interrupt.probeToMs !== toMs) return;
  judge(call, { ...interrupt, probeToMs: null, heard: text.trim() });
}

export function onGated(call: Call, id: string, verdict: "stop" | "go" | null) {
  const { interrupt } = call.state;
  if (interrupt?.ask?.id !== id) return;
  if (verdict === "stop") takeTheFloor(call, interrupt);
  else judge(call, { ...interrupt, ask: null, passed: interrupt.ask.heard });
}

function judge(call: Call, interrupt: Interrupt) {
  const { state, effects } = call;
  state.interrupt = interrupt;
  if (interrupt.ask !== null) return;
  const { heard, started } = interrupt;
  const ended = !interrupt.latest.speaking && interrupt.probeToMs === null;
  if (!hasNewWords(interrupt)) {
    if (ended) playOn(call, interrupt);
  } else if (!state.gate) {
    takeTheFloor(call, interrupt);
  } else if (ended || wordCount(heard) > 1) {
    const ask = { id: `${started.speechMs}:${heard}`, heard };
    state.interrupt = { ...interrupt, ask };
    effects.push({
      type: "askGate",
      ...ask,
      agentSaid: agentSaying(state),
      endsCall: goodbyeReply(state) !== null,
      fromMs: started.speechMs,
    });
  }
}

function takeTheFloor(call: Call, interrupt: Interrupt) {
  const { pending } = call.state;
  if (interrupt.over === "thinking" && pending?.kind === "sent") recall(call, pending);
  else stopSpeaking(call);
  handOver(call, interrupt);
}

function handOver(call: Call, { started, latest }: Interrupt) {
  call.state.interrupt = null;
  onVad(call, started);
  if (!latest.speaking) onVad(call, latest);
}

function playOn({ state }: Call, { passed }: Interrupt) {
  state.interrupt = null;
  if (passed !== null) state.asides = [...state.asides, passed];
}

export function onAgentDone(call: Call) {
  const { interrupt } = call.state;
  if (interrupt?.over !== "reply") return;
  const { latest, probeToMs, passed, heard } = interrupt;
  if (!latest.speaking && probeToMs === null && passed === heard) playOn(call, interrupt);
  else handOver(call, interrupt);
}

export function dropNearSilence({ state }: Call, fromMs: number) {
  if (state.interrupt?.started.speechMs === fromMs) state.interrupt = null;
  else if (state.mic.kind === "speaking" && state.mic.startMs === fromMs) {
    state.mic = { kind: "idle" };
  }
}

function agentSaying(state: Call["state"]): string {
  const item = state.queue.sent[0];
  if (item === undefined) return "";
  const reply = state.replies.find((candidate) => candidate.id === replyOf(item.id));
  const playback = state.playback.get(reply?.id ?? "");
  const said =
    reply !== undefined && playback?.kind === "playing" && playback.started > 0
      ? speechChunks(withoutEndCall(reply.text)).slice(0, playback.started).join(" ")
      : item.text;
  return said.split(/\s+/).filter(Boolean).slice(-AGENT_SAID_WORDS).join(" ");
}

function hasNewWords({ heard, passed }: Interrupt): boolean {
  return wordCount(heard) > 0 && heard !== passed;
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => /\w/.test(word)).length;
}
