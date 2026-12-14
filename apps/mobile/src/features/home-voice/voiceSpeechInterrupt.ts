import { isTalking, onVad, PRE_ROLL_MS } from "./endOfTurn";
import { withoutEndCall } from "./endCall";
import { speechChunks } from "./speakable";
import { canRecall, recall } from "./voiceSpeechLine";
import { goodbyeReply, isSpeaking, replyOf, stopSpeaking } from "./voiceSpeechReplies";
import type { Call, Interrupt, VadEvent } from "./voiceSpeechTypes";

const DUCK_LEVEL = 0.25;
const OPENER_DIP = 0.8;
const CONFIRM_MS = 250;
const THINKING_CAP_MS = 3_000;
const GATE_WAIT_MS = 1_500;
const AGENT_SAID_WORDS = 25;

export function playbackVolume({ interrupt, queue }: Call["state"]): number {
  if (interrupt === null) return 1;
  const item = queue.sent[0];
  if (!item || replyOf(item.id) !== "opener") return DUCK_LEVEL;
  if (!interrupt.latest.speaking) return 1;
  const { heard, heardBeforeSegment } = interrupt;
  const hasCurrentWords = heard !== heardBeforeSegment && wordCount(heard) > 0;
  return hasCurrentWords ? DUCK_LEVEL : OPENER_DIP;
}

export function onVoice(call: Call, event: VadEvent) {
  const { state } = call;
  const { interrupt } = state;
  const thinking = canRecall(state);
  const overAgent = !isTalking(state.mic) && (thinking || isSpeaking(state));
  if (interrupt === null && !overAgent) return onVad(call, event);
  if (interrupt === null) {
    if (!event.speaking) return;
    state.interrupt = {
      over: thinking ? "thinking" : "reply",
      started: event,
      latest: event,
      heardBeforeSegment: "",
      probeToMs: null,
      heard: "",
      ask: null,
      passed: null,
    };
  } else if (event.speaking !== interrupt.latest.speaking) {
    state.interrupt = {
      ...interrupt,
      latest: event,
      heardBeforeSegment: interrupt.heard,
      probeToMs: null,
    };
    if (!event.speaking) probe(call, state.interrupt, event.speechMs);
  }
}

export function onInterruptTick(call: Call, atMs: number) {
  const { interrupt } = call.state;
  if (interrupt === null) return;
  const { over, started, latest, probeToMs, ask } = interrupt;
  if (over === "thinking" && atMs - started.atMs >= THINKING_CAP_MS) {
    if (hasNewWords(interrupt)) takeTheFloor(call, interrupt);
    else if (latest.speaking) handOver(call, interrupt);
    else playOn(call, interrupt);
    return;
  }
  if (ask !== null && atMs - ask.atMs > GATE_WAIT_MS) {
    const passed = { ...interrupt, ask: null, passed: ask.heard };
    call.state.late = { id: ask.id, interrupt: passed };
    judge(call, passed, atMs);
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

export function onProbed(
  call: Call,
  event: {
    readonly speechMs: number;
    readonly toMs: number;
    readonly text: string;
    readonly atMs: number;
  },
) {
  const { interrupt } = call.state;
  if (interrupt?.started.speechMs !== event.speechMs || interrupt.probeToMs !== event.toMs) return;
  judge(call, { ...interrupt, probeToMs: null, heard: event.text.trim() }, event.atMs);
}

export function onGated(call: Call, id: string, verdict: "stop" | "go" | null, atMs: number) {
  const { interrupt, late } = call.state;
  if (late?.id === id) {
    call.state.late = null;
    if (verdict === "stop") stopLate(call, late.interrupt);
  } else if (interrupt?.ask?.id === id) {
    if (verdict === "stop") takeTheFloor(call, interrupt);
    else judge(call, { ...interrupt, ask: null, passed: interrupt.ask.heard }, atMs);
  }
}

function stopLate(call: Call, late: Interrupt) {
  const { state } = call;
  if (state.interrupt !== null) takeTheFloor(call, state.interrupt);
  else if (isSpeaking(state)) {
    state.asides = state.asides.filter((aside) => aside !== late.passed);
    takeTheFloor(call, late);
  }
}

function judge(call: Call, interrupt: Interrupt, atMs: number) {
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
    const id = `${started.speechMs}:${heard}`;
    state.interrupt = { ...interrupt, ask: { id, heard, atMs } };
    effects.push({
      type: "askGate",
      id,
      heard,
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

function playOn({ state }: Call, interrupt: Interrupt) {
  const { passed, started } = interrupt;
  state.interrupt = null;
  if (state.late?.interrupt.started === started) state.late = { ...state.late, interrupt };
  if (passed !== null) state.asides = [...state.asides, passed];
}

export function onAgentDone(call: Call) {
  const { interrupt } = call.state;
  call.state.late = null;
  if (interrupt?.over !== "reply") return;
  const { latest, probeToMs, passed, heard } = interrupt;
  if (!latest.speaking && probeToMs === null && passed === heard) playOn(call, interrupt);
  else handOver(call, interrupt);
}

export function dropSegment({ state }: Call, fromMs: number) {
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
