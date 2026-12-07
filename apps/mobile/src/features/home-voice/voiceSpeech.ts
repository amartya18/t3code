import type { OrchestrationV2RunStatus } from "@t3tools/contracts";

import type { VoiceModelPart } from "../../../modules/t3-voice-mode";
import {
  dropTurn,
  isTurnOpen,
  onScored,
  onTranscribed,
  onTurnTick,
  type Mic,
  type Piece,
  type TurnConfig,
  type VadEvent,
} from "./endOfTurn";
import type { SegmentVerdict } from "./noiseFloor";
import {
  dropNearSilence,
  DUCK_LEVEL,
  onAgentDone,
  onGated,
  onInterruptTick,
  onProbed,
  onVoice,
  type Interrupt,
  type LateAsk,
} from "./voiceSpeechInterrupt";
import {
  holdsSends,
  isOpen,
  sendLine,
  settlePending,
  stopRuns,
  type Line,
  type Pending,
  type Stop,
} from "./voiceSpeechLine";
import {
  dropLostSpeech,
  EMPTY_QUEUE,
  goodbyeReply,
  isSpeaking,
  onPlayback,
  say,
  speakReplies,
  stopSpeaking,
  takeVoiceNote,
  type ReplyPlayback,
  type SpeechItem,
} from "./voiceSpeechReplies";

export type VoiceEngineStatus =
  | { readonly kind: "downloading"; readonly fraction: number }
  | {
      readonly kind:
        | "checking"
        | "downloadFailed"
        | "starting"
        | "listening"
        | "interrupted"
        | "suspended"
        | "micDenied"
        | "failed";
    };

export interface AgentReply {
  readonly id: string;
  readonly text: string;
  readonly streaming: boolean;
  readonly runId: string | null;
}

export interface VoiceRun {
  readonly id: string;
  readonly userMessageId: string;
  readonly status: OrchestrationV2RunStatus;
  readonly tools: ReadonlyArray<string>;
  readonly held: ReadonlyArray<string>;
}

type Link =
  | { readonly kind: "online" | "saidLost" | "returned" }
  | { readonly kind: "lost"; readonly atMs: number };

export interface VoiceSpeechState {
  readonly engine: VoiceEngineStatus;
  readonly link: Link;
  readonly gate: boolean;
  readonly mic: Mic;
  readonly pieces: ReadonlyArray<Piece>;
  readonly interrupt: Interrupt | null;
  readonly late: LateAsk | null;
  readonly own: Line | null;
  readonly pending: Pending | null;
  readonly stopped: ReadonlyArray<Stop>;
  readonly runs: ReadonlyArray<VoiceRun>;
  readonly replies: ReadonlyArray<AgentReply>;
  readonly playback: ReadonlyMap<string, ReplyPlayback>;
  readonly opener: string | null;
  readonly queue: {
    readonly sent: ReadonlyArray<SpeechItem>;
    readonly waiting: ReadonlyArray<SpeechItem>;
    readonly stillSinceMs: number | null;
  };
  readonly asides: ReadonlyArray<string>;
  readonly news: ReadonlyArray<string>;
  readonly ended: boolean;
}

export type VoiceSpeechEvent =
  | { readonly type: "modelStatus"; readonly ready: boolean }
  | {
      readonly type: "models";
      readonly state: "downloading" | "ready" | "failed";
      readonly part: VoiceModelPart | null;
      readonly fraction: number;
    }
  | { readonly type: "started" }
  | { readonly type: "startFailed"; readonly code: string }
  | { readonly type: "retry" }
  | { readonly type: "interruption"; readonly phase: "began" | "ended" }
  | { readonly type: "callAudio"; readonly active: boolean }
  | { readonly type: "error"; readonly code: string; readonly message: string }
  | { readonly type: "connection"; readonly online: boolean; readonly atMs: number }
  | { readonly type: "gate"; readonly ready: boolean }
  | {
      readonly type: "gated";
      readonly id: string;
      readonly verdict: "stop" | "go" | null;
      readonly atMs: number;
    }
  | { readonly type: "news"; readonly text: string }
  | { readonly type: "muted"; readonly muted: boolean }
  | { readonly type: "tick"; readonly atMs: number }
  | VadEvent
  | {
      readonly type: "segment";
      readonly fromMs: number;
      readonly peak: number;
      readonly verdict: SegmentVerdict;
    }
  | { readonly type: "scored"; readonly toMs: number; readonly probability: number }
  | {
      readonly type: "transcribed";
      readonly fromMs: number;
      readonly text: string;
      readonly messageId: string;
    }
  | {
      readonly type: "probed";
      readonly speechMs: number;
      readonly toMs: number;
      readonly text: string;
      readonly atMs: number;
    }
  | {
      readonly type: "playback";
      readonly id: string;
      readonly state: "started" | "finished" | "stopped";
    }
  | { readonly type: "sent"; readonly ok: boolean; readonly messageId: string }
  | {
      readonly type: "thread";
      readonly replies: ReadonlyArray<AgentReply>;
      readonly userMessageIds: ReadonlySet<string>;
      readonly runs: ReadonlyArray<VoiceRun>;
    };

export type VoiceSpeechEffect =
  | { readonly type: "checkModels" | "download" | "start" | "stop" | "ready" | "hangUp" }
  | { readonly type: "setMuted"; readonly muted: boolean }
  | { readonly type: "scoreTurn" | "transcribe"; readonly fromMs: number; readonly toMs: number }
  | {
      readonly type: "probe";
      readonly fromMs: number;
      readonly toMs: number;
      readonly speechMs: number;
    }
  | {
      readonly type: "askGate";
      readonly id: string;
      readonly heard: string;
      readonly agentSaid: string;
      readonly endsCall: boolean;
      readonly fromMs: number;
    }
  | { readonly type: "send"; readonly text: string; readonly messageId: string }
  | { readonly type: "stopRun"; readonly runId: string; readonly queued: boolean }
  | { readonly type: "holdSends"; readonly held: boolean }
  | { readonly type: "news"; readonly text: string }
  | { readonly type: "speak"; readonly id: string; readonly text: string }
  | { readonly type: "stopSpeech"; readonly fadeMs: number }
  | { readonly type: "duck"; readonly level: number };

export interface VoiceSpeechStep {
  readonly state: VoiceSpeechState;
  readonly effects: ReadonlyArray<VoiceSpeechEffect>;
}

export interface Call {
  readonly state: { -readonly [Key in keyof VoiceSpeechState]: VoiceSpeechState[Key] };
  readonly effects: Array<VoiceSpeechEffect>;
  readonly config: TurnConfig;
}

const DOWNLOAD_SHARE: Record<VoiceModelPart, readonly [from: number, to: number]> = {
  vad: [0, 0.005],
  asr: [0.005, 0.845],
  turn: [0.845, 0.87],
  tts: [0.87, 1],
};

const SILENT_ENGINE: ReadonlySet<VoiceEngineStatus["kind"]> = new Set([
  "interrupted",
  "suspended",
  "failed",
  "micDenied",
]);

const LINK_LOST_MS = 3_000;
const LINK_LOST = "I've lost the connection to the server.";
const LINK_BACK = "I'm back online.";

export function openVoiceSpeech(
  heard: ReadonlyArray<string> | null,
  opener: string | null = null,
): VoiceSpeechStep {
  return {
    state: {
      engine: { kind: "checking" },
      link: { kind: "online" },
      gate: false,
      mic: { kind: "idle" },
      pieces: [],
      interrupt: null,
      late: null,
      own: null,
      pending: null,
      stopped: [],
      runs: [],
      replies: [],
      playback: new Map((heard ?? []).map((id) => [id, { kind: "whole" }])),
      opener,
      queue: EMPTY_QUEUE,
      asides: [],
      news: [],
      ended: false,
    },
    effects: [{ type: "checkModels" }],
  };
}

export function stepVoiceSpeech(
  before: VoiceSpeechState,
  event: VoiceSpeechEvent,
  config: TurnConfig,
): VoiceSpeechStep {
  const call: Call = { state: { ...before }, effects: [], config };
  const { state, effects } = call;
  onEvent(call, event);
  sendLine(call);
  stopRuns(call);
  speakReplies(call);
  settlePending(call);
  sayLinkBack(call);
  hangUpAfterGoodbye(call);
  sendNews(call);

  const held = holdsSends(state);
  const gateBack = state.gate && !before.gate;
  if (held !== holdsSends(before) || (held && gateBack)) effects.push({ type: "holdSends", held });
  if ((state.interrupt === null) !== (before.interrupt === null)) {
    effects.push({ type: "duck", level: state.interrupt === null ? 1 : DUCK_LEVEL });
  }
  return { state, effects };
}

export function needsTicks(state: VoiceSpeechState): boolean {
  return (
    state.mic.kind === "paused" ||
    state.link.kind === "lost" ||
    state.interrupt !== null ||
    isSpeaking(state)
  );
}

function onEvent(call: Call, event: VoiceSpeechEvent) {
  const { state, effects } = call;
  switch (event.type) {
    case "modelStatus":
    case "models":
    case "started":
    case "startFailed":
    case "retry":
    case "interruption":
    case "callAudio":
    case "error":
      return onEngine(call, event);
    case "connection":
      return onConnection(call, event.online, event.atMs);
    case "gate":
      state.gate = event.ready;
      return;
    case "gated":
      return onGated(call, event.id, event.verdict, event.atMs);
    case "news":
      state.news = [...state.news, event.text];
      return;
    case "muted":
      state.interrupt = null;
      dropTurn(call);
      state.mic = { kind: event.muted ? "muted" : "idle" };
      effects.push({ type: "setMuted", muted: event.muted });
      return;
    case "tick": {
      sayLinkLost(call, event.atMs);
      const agentDone = dropLostSpeech(call, event.atMs);
      if (agentDone) onAgentDone(call);
      onInterruptTick(call, event.atMs);
      return onTurnTick(call, event.atMs);
    }
    case "vad":
      return onVoice(call, event);
    case "segment":
      if (event.verdict.kind === "judged" && event.verdict.nearSilent) {
        dropNearSilence(call, event.fromMs);
      }
      return;
    case "scored":
      return onScored(call, event.toMs, event.probability);
    case "transcribed":
      return onTranscribed(call, event.fromMs, { text: event.text, messageId: event.messageId });
    case "probed":
      return onProbed(call, event);
    case "playback": {
      const agentDone = onPlayback(call, event.id, event.state);
      if (agentDone) onAgentDone(call);
      return;
    }
    case "sent":
      if (event.ok) return;
      if (state.own?.messageId === event.messageId) state.own = null;
      if (state.pending?.messageId === event.messageId) state.pending = null;
      return;
    case "thread":
      state.replies = event.replies;
      state.runs = event.runs;
      if (state.own !== null && event.userMessageIds.has(state.own.messageId)) state.own = null;
      return;
  }
}

type EngineEvent = Extract<
  VoiceSpeechEvent,
  {
    type:
      | "modelStatus"
      | "models"
      | "started"
      | "startFailed"
      | "retry"
      | "interruption"
      | "callAudio"
      | "error";
  }
>;

function onEngine(call: Call, event: EngineEvent) {
  const { state, effects } = call;
  const { engine } = state;
  const download = () => {
    state.engine = { kind: "downloading", fraction: 0 };
    effects.push({ type: "download" });
  };
  const start = () => {
    state.engine = { kind: "starting" };
    effects.push({ type: "start" });
  };
  switch (event.type) {
    case "modelStatus":
      if (engine.kind !== "checking") return;
      return event.ready ? start() : download();
    case "models": {
      if (engine.kind !== "downloading") return;
      if (event.state === "ready") return start();
      if (event.state === "failed") {
        state.engine = { kind: "downloadFailed" };
        return;
      }
      const [from, to] = event.part === null ? [0, 1] : DOWNLOAD_SHARE[event.part];
      const fraction = from + (to - from) * event.fraction;
      if (fraction > engine.fraction) state.engine = { kind: "downloading", fraction };
      return;
    }
    case "started":
      state.engine = { kind: "listening" };
      effects.push({ type: "ready" });
      return;
    case "startFailed":
      if (event.code === "models_missing") return download();
      state.engine = { kind: event.code === "permission_denied" ? "micDenied" : "failed" };
      return;
    case "retry":
      if (engine.kind === "downloadFailed") return download();
      state.engine = { kind: "checking" };
      effects.push({ type: "checkModels" });
      return;
    case "interruption":
      if (event.phase === "began" && engine.kind === "listening") goQuiet(call, "interrupted");
      if (event.phase === "ended" && engine.kind === "interrupted") {
        state.engine = { kind: "listening" };
      }
      return;
    case "callAudio": {
      const silent = SILENT_ENGINE.has(engine.kind);
      if (event.active) return silent ? start() : undefined;
      if (!silent && engine.kind !== "starting" && engine.kind !== "listening") return;
      goQuiet(call, "suspended");
      effects.push({ type: "stop" });
      return;
    }
    case "error":
      if (event.code === "engine_restart_failed") goQuiet(call, "failed");
      return;
  }
}

function goQuiet(call: Call, kind: "interrupted" | "suspended" | "failed") {
  dropTurn(call);
  stopSpeaking(call, 0);
  call.state.interrupt = null;
  call.state.engine = { kind };
}

function canSayNotice(state: Call["state"]): boolean {
  return state.engine.kind === "listening" && !isTurnOpen(state);
}

function onConnection({ state }: Call, online: boolean, atMs: number) {
  const { kind } = state.link;
  if (!online && kind === "online") state.link = { kind: "lost", atMs };
  if (!online && kind === "returned") state.link = { kind: "saidLost" };
  if (online && kind === "lost") state.link = { kind: "online" };
  if (online && kind === "saidLost") state.link = { kind: "returned" };
}

function sayLinkLost(call: Call, atMs: number) {
  const { state } = call;
  const due = state.link.kind === "lost" && atMs - state.link.atMs >= LINK_LOST_MS;
  if (!due || !canSayNotice(state)) return;
  state.link = { kind: "saidLost" };
  say(call, [{ id: `lost:${atMs}`, text: LINK_LOST }]);
}

function sayLinkBack(call: Call) {
  const { state } = call;
  if (state.link.kind !== "returned" || !canSayNotice(state)) return;
  state.link = { kind: "online" };
  say(call, [{ id: "back:online", text: LINK_BACK }]);
}

function hangUpAfterGoodbye({ state, effects }: Call) {
  const goodbye = goodbyeReply(state);
  if (state.ended || goodbye === null) return;
  const heard = state.playback.get(goodbye)?.kind === "whole";
  if (!heard && !SILENT_ENGINE.has(state.engine.kind)) return;
  state.ended = true;
  effects.push({ type: "hangUp" });
}

function sendNews(call: Call) {
  const { state, effects } = call;
  const busy =
    state.ended ||
    state.own !== null ||
    state.interrupt !== null ||
    isTurnOpen(state) ||
    isSpeaking(state) ||
    state.runs.some(isOpen);
  if (busy || state.news.length === 0) return;
  const text = [takeVoiceNote(call), ...state.news].filter((part) => part !== null).join("\n\n");
  state.news = [];
  effects.push({ type: "news", text });
}
