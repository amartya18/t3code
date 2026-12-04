import type { OrchestrationV2RunStatus } from "@t3tools/contracts";

import type { VoiceModelPart } from "../../../modules/t3-voice-mode";
import { goodbyeReply, withoutEndCall } from "./endCall";
import {
  dropLiveTurn,
  hasLiveTurn,
  INITIAL_TURN_STATE,
  isTurnOpen,
  PRE_ROLL_MS,
  stepTurn,
  type TurnConfig,
  type TurnEffect,
  type TurnEvent,
  type TurnState,
} from "./endOfTurn";
import { nearSilenceLine, type SegmentStart, type SegmentVerdict } from "./noiseFloor";
import { nextSpeechChunks, speechChunks } from "./speakable";
import {
  bargeIn,
  EMPTY_SPEECH_QUEUE,
  enqueue,
  isSpeaking,
  onPlayback,
  type SpeechItem,
  type SpeechQueue,
} from "./speechQueue";
import {
  LINK_ONLINE,
  noticeLinkLost,
  onConnection,
  type Notice,
  type VoiceLink,
} from "./voiceLink";
import { voiceNote } from "./voiceNote";
import { interruptLog, scoreLine, timingLog, type TurnTiming } from "./voiceSpeechLog";

export type VoiceEngineStatus =
  | { readonly kind: "checking" }
  | { readonly kind: "downloading"; readonly fraction: number }
  | { readonly kind: "downloadFailed" }
  | { readonly kind: "starting" }
  | { readonly kind: "listening" }
  | { readonly kind: "interrupted" }
  | { readonly kind: "micDenied" }
  | { readonly kind: "failed" };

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

interface Line {
  readonly words: string;
  readonly messageId: string;
}

type Pending = { readonly kind: "sent" | "playing" | "recalled" } & Line;

interface Stop {
  readonly messageId: string;
  readonly asked: {
    readonly status: OrchestrationV2RunStatus;
    readonly atMs: number;
    readonly refused: boolean;
  } | null;
  readonly asks: number;
}

export interface OwnLine {
  readonly text: string;
  readonly messageId: string;
}

export type ReplyShown =
  | { readonly kind: "spoken"; readonly text: string }
  | { readonly kind: "whole" }
  | { readonly kind: "cut"; readonly heard: number };

const WHOLE: ReplyShown = { kind: "whole" };

interface ReplyProgress {
  readonly spoken: number;
  readonly played: number;
  readonly revision: number;
  readonly done: boolean;
}

type CallEnding =
  | { readonly kind: "open" }
  | { readonly kind: "goodbye"; readonly replyId: string }
  | { readonly kind: "ended" };

const OPEN: CallEnding = { kind: "open" };

type VadReport = Omit<Extract<TurnEvent, { type: "vad" }>, "type">;

interface GateAsk {
  readonly id: string;
  readonly heard: string;
  readonly atMs: number;
}

interface Interrupt {
  readonly heardAtMs: number;
  readonly speechMs: number;
  readonly latest: VadReport;
  readonly probeToMs: number | null;
  readonly heard: string;
  readonly firstWordsAtMs: number | null;
  readonly asks: number;
  readonly ask: GateAsk | null;
  readonly passed: string | null;
  readonly hold: boolean;
}

export interface VoiceSpeechState {
  readonly engine: VoiceEngineStatus;
  readonly turn: TurnState;
  readonly interrupt: Interrupt | null;
  readonly timedOutAsk: { readonly ask: GateAsk; readonly interrupt: Interrupt } | null;
  readonly queue: SpeechQueue;
  readonly volume: number;
  readonly own: OwnLine | null;
  readonly replies: ReadonlyArray<AgentReply>;
  readonly progress: ReadonlyMap<string, ReplyProgress>;
  readonly shown: ReadonlyMap<string, ReplyShown>;
  readonly reported: ReadonlySet<string>;
  readonly link: VoiceLink;
  readonly notices: ReadonlyArray<Notice>;
  readonly news: ReadonlyArray<string>;
  readonly agentWorking: boolean;
  readonly ending: CallEnding;
  readonly timing: TurnTiming | null;
  readonly speechMovedAtMs: number | null;
  readonly output: string | null;
  readonly gate: boolean;
  readonly asides: ReadonlyArray<string>;
  readonly pending: Pending | null;
  readonly stopped: ReadonlyArray<Stop>;
  readonly runs: ReadonlyArray<VoiceRun>;
  readonly heldSends: boolean;
}

export interface VoiceSpeechConfig extends TurnConfig {
  readonly voiceBargeIn: boolean;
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
  | { readonly type: "route"; readonly output: string }
  | { readonly type: "gate"; readonly ready: boolean }
  | {
      readonly type: "gated";
      readonly id: string;
      readonly verdict: "stop" | "go" | null;
      readonly detail: string;
      readonly atMs: number;
    }
  | { readonly type: "news"; readonly text: string }
  | { readonly type: "working"; readonly working: boolean }
  | {
      readonly type: "stopAnswered";
      readonly runId: string;
      readonly accepted: boolean;
      readonly atMs: number;
    }
  | { readonly type: "connection"; readonly online: boolean; readonly atMs: number }
  | { readonly type: "error"; readonly code: string; readonly message: string }
  | TurnEvent
  | {
      readonly type: "segment";
      readonly fromMs: number;
      readonly peak: number;
      readonly verdict: SegmentVerdict;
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
      readonly atMs: number;
    }
  | {
      readonly type: "speakFailed";
      readonly id: string;
      readonly code: string;
      readonly atMs: number;
    }
  | {
      readonly type: "sent";
      readonly ok: boolean;
      readonly messageId: string;
      readonly atMs: number;
    }
  | {
      readonly type: "thread";
      readonly replies: ReadonlyArray<AgentReply>;
      readonly userMessageIds: ReadonlySet<string>;
      readonly runs: ReadonlyArray<VoiceRun>;
      readonly atMs: number;
    };

export type VoiceSpeechEffect =
  | { readonly type: "checkModels" }
  | { readonly type: "download" }
  | { readonly type: "start" }
  | { readonly type: "setMuted"; readonly muted: boolean }
  | Extract<TurnEffect, { type: "scoreTurn" | "transcribe" }>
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
  | { readonly type: "duck"; readonly level: number }
  | { readonly type: "ready" }
  | { readonly type: "hangUp" }
  | { readonly type: "log"; readonly line: string };

export interface VoiceSpeechStep {
  readonly state: VoiceSpeechState;
  readonly effects: ReadonlyArray<VoiceSpeechEffect>;
}

const INITIAL: VoiceSpeechState = {
  engine: { kind: "checking" },
  turn: INITIAL_TURN_STATE,
  interrupt: null,
  timedOutAsk: null,
  queue: EMPTY_SPEECH_QUEUE,
  volume: 1,
  own: null,
  replies: [],
  progress: new Map(),
  shown: new Map(),
  reported: new Set(),
  link: LINK_ONLINE,
  notices: [],
  news: [],
  agentWorking: false,
  ending: OPEN,
  timing: null,
  speechMovedAtMs: null,
  output: null,
  gate: false,
  asides: [],
  pending: null,
  stopped: [],
  runs: [],
  heldSends: false,
};

/** Longer than any one chunk takes to synthesize and play, so only a lost playback event trips it. */
const SPEECH_STALL_MS = 30_000;

const DUCK_LEVEL = 0.25;
const STOP_FADE_MS = 80;
const INTERRUPT_CONFIRM_MS = 250;
const GATE_TIMEOUT_MS = 1_500;
const AGENT_SAID_WORDS = 25;
const HOLD_CAP_MS = 3_000;
const STOP_RETRY_MS = 500;
const MAX_STOP_ASKS = 8;

const DOWNLOAD_SHARE: Record<VoiceModelPart, readonly [number, number]> = {
  vad: [0, 0.005],
  asr: [0.005, 0.845],
  turn: [0.845, 0.87],
  tts: [0.87, 1],
};

export function openVoiceSpeech(previous: VoiceSpeechState | null): VoiceSpeechStep {
  const state =
    previous === null
      ? INITIAL
      : {
          ...INITIAL,
          turn: { ...INITIAL_TURN_STATE, count: previous.turn.count },
          queue: bargeIn(previous.queue).queue,
          replies: previous.replies,
          progress: previous.progress,
          shown: new Map(
            previous.replies.map((reply) => {
              const shown = previous.shown.get(reply.id);
              return [reply.id, shown?.kind === "cut" ? shown : WHOLE];
            }),
          ),
          reported: previous.reported,
          news: previous.news,
          pending: previous.pending?.kind === "recalled" ? previous.pending : null,
          stopped: previous.stopped,
          runs: previous.runs,
        };
  return syncHold(
    resendStranded({ state: showUnheard(state), effects: [{ type: "checkModels" }] }),
    previous ?? INITIAL,
  );
}

export function stepVoiceSpeech(
  state: VoiceSpeechState,
  event: VoiceSpeechEvent,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const step = resumeAfterHold(resendStranded(stepWatched(state, event, config)), state);
  const shown = speechOff(step.state.engine) ? showAll(step.state) : showUnheard(step.state);
  return syncHold(
    then(hangUpAfterGoodbye(shown === step.state ? step : { ...step, state: shown }), deliverNews),
    state,
  );
}

function resumeAfterHold(step: VoiceSpeechStep, before: VoiceSpeechState): VoiceSpeechStep {
  return before.interrupt !== null && step.state.interrupt === null
    ? then(step, speakReplies)
    : step;
}

function syncHold(step: VoiceSpeechStep, before: VoiceSpeechState): VoiceSpeechStep {
  const { state } = step;
  const judging = state.interrupt?.hold === true;
  const held = judging || state.stopped.some((stop) => runOpen(state, stop.messageId));
  const began = judging && before.interrupt?.hold !== true;
  const regained = held && state.gate && !before.gate;
  if (held === state.heldSends && !began && !regained) return step;
  return {
    state: { ...state, heldSends: held },
    effects: [
      ...step.effects,
      { type: "holdSends", held },
      { type: "log", line: `[voice] ${held ? "holding" : "released"} the agent's sends to Home` },
    ],
  };
}

function speakNotices(state: VoiceSpeechState): VoiceSpeechStep {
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

function hangUpAfterGoodbye(step: VoiceSpeechStep): VoiceSpeechStep {
  const { state } = step;
  if (state.ending.kind !== "goodbye") return step;
  if (amarAhead(state)) return { ...step, state: { ...state, ending: OPEN } };
  const progress = state.progress.get(state.ending.replyId);
  const unheard =
    progress === undefined ||
    !allPlayed(progress) ||
    state.shown.get(state.ending.replyId)?.kind === "cut";
  if (!speechOff(state.engine) && unheard) return step;
  return {
    state: { ...state, ending: { kind: "ended" } },
    effects: [...step.effects, { type: "hangUp" }],
  };
}

function amarAhead(state: VoiceSpeechState): boolean {
  return isTurnOpen(state.turn) || state.own !== null;
}

function speechOff(engine: VoiceEngineStatus): boolean {
  return engine.kind !== "checking" && engine.kind !== "starting" && engine.kind !== "listening";
}

function showUnheard(state: VoiceSpeechState): VoiceSpeechState {
  let shown = state.shown;
  for (const [id, progress] of state.progress) {
    const stale = progress.revision < state.queue.revision && !allPlayed(progress);
    if (stale && shown.get(id)?.kind !== "cut") {
      shown = new Map(shown).set(id, { kind: "cut", heard: progress.played });
    }
  }
  return shown === state.shown ? state : { ...state, shown };
}

function showAll(state: VoiceSpeechState): VoiceSpeechState {
  const hidden = state.replies.filter((reply) => {
    const kind = state.shown.get(reply.id)?.kind;
    return kind !== "whole" && kind !== "cut";
  });
  if (hidden.length === 0) return state;
  const shown = new Map(state.shown);
  for (const reply of hidden) shown.set(reply.id, WHOLE);
  return { ...state, shown };
}

function stepWatched(
  state: VoiceSpeechState,
  event: VoiceSpeechEvent,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  if (event.type === "tick" && isSpeaking(state.queue)) {
    if (state.speechMovedAtMs === null) {
      return then(
        stepSpeech({ ...state, speechMovedAtMs: event.atMs }, event, config),
        speakNotices,
      );
    }
    if (event.atMs - state.speechMovedAtMs > SPEECH_STALL_MS) {
      return then(stopSpeaking(state, 0), (next) => ({
        state: next,
        effects: [
          { type: "log", line: "[voice] speech stalled with no playback event; dropped it" },
        ],
      }));
    }
  }
  const step = then(stepSpeech(state, event, config), speakNotices);
  if (step.state.queue.sent === state.queue.sent) return step;
  const movedAt = "atMs" in event ? event.atMs : null;
  return { ...step, state: { ...step.state, speechMovedAtMs: movedAt } };
}

function stepSpeech(
  state: VoiceSpeechState,
  event: VoiceSpeechEvent,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  switch (event.type) {
    case "modelStatus":
      if (state.engine.kind !== "checking") return stay(state);
      return event.ready ? start(state) : download(state);
    case "models":
      return onModels(state, event);
    case "started":
      if (state.engine.kind !== "starting") return stay(state);
      return then(
        { state: { ...state, engine: { kind: "listening" } }, effects: [{ type: "ready" }] },
        speakReplies,
      );
    case "startFailed":
      if (state.engine.kind !== "starting" && state.engine.kind !== "checking") return stay(state);
      if (event.code === "permission_denied") return stay(withEngine(state, { kind: "micDenied" }));
      if (event.code === "models_missing") return download(state);
      return {
        state: withEngine(state, { kind: "failed" }),
        effects: [{ type: "log", line: `[voice] start failed: ${event.code}` }],
      };
    case "retry":
      if (state.engine.kind === "downloadFailed") return download(state);
      if (state.engine.kind === "failed") return check(state);
      return stay(state);
    case "interruption":
      return onInterruption(state, event.phase);
    case "route":
      return onRoute(state, event.output);
    case "connection":
      return stay(onConnection(state, event.online, event.atMs));
    case "gate":
      return state.gate === event.ready
        ? stay(state)
        : {
            state: { ...state, gate: event.ready },
            effects: [{ type: "log", line: `[voice] gate ${event.ready ? "ready" : "not ready"}` }],
          };
    case "gated":
      return onGated(state, event, config);
    case "news":
      return stay({ ...state, news: [...state.news, event.text] });
    case "working":
      return stay({ ...state, agentWorking: event.working });
    case "stopAnswered":
      return stay(onStopAnswered(state, event.runId, event.accepted));
    case "error":
      return onError(state, event);
    case "muted":
      return onMuted(state, event, config);
    case "tick":
      return then(
        then(
          probeInterrupt(
            state.engine.kind === "listening" ? noticeLinkLost(state, event.atMs) : state,
            event.atMs,
            config,
          ),
          (next) => withTurn(next, event, config),
        ),
        (next) => stopRuns(next, event.atMs),
      );
    case "segment":
      return onSegment(state, event);
    case "vad":
      return state.interrupt !== null || isSpeaking(state.queue) || holdable(state, config)
        ? onVoiceOverAgent(state, event, config)
        : withTurn(state, event, config);
    case "scored":
    case "transcribed":
      return withTurn(state, event, config);
    case "probed":
      return onProbed(state, event, config);
    case "playback":
      return onPlaybackEvent(state, event, config);
    case "speakFailed":
      return then(
        onPlaybackEvent(
          state,
          { type: "playback", id: event.id, state: "stopped", atMs: event.atMs },
          config,
        ),
        (next) => onSpeakFailed(next, event),
      );
    case "sent":
      return onSent(state, event);
    case "thread":
      return then(
        stopRuns(
          dropStoppedReplies(
            settlePending({
              ...state,
              replies: event.replies,
              runs: event.runs,
              own:
                state.own !== null && event.userMessageIds.has(state.own.messageId)
                  ? null
                  : state.own,
            }),
          ),
          event.atMs,
        ),
        (next) => speakReplies(noteGoodbye(noteFirstText(next, event.atMs))),
      );
  }
}

export function needsTicks(state: VoiceSpeechState): boolean {
  return (
    state.turn.live.kind === "paused" ||
    isSpeaking(state.queue) ||
    state.link.kind === "lost" ||
    state.interrupt !== null ||
    state.stopped.some((stop) => awaitingRetry(state, stop))
  );
}

function onModels(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "models" }>,
): VoiceSpeechStep {
  if (state.engine.kind !== "downloading") return stay(state);
  if (event.state === "ready") return start(state);
  if (event.state === "failed") return stay(withEngine(state, { kind: "downloadFailed" }));
  const [from, to] = event.part === null ? [0, 1] : DOWNLOAD_SHARE[event.part];
  const fraction = Math.max(state.engine.fraction, from + (to - from) * event.fraction);
  return fraction === state.engine.fraction
    ? stay(state)
    : stay(withEngine(state, { kind: "downloading", fraction }));
}

function onInterruption(state: VoiceSpeechState, phase: "began" | "ended"): VoiceSpeechStep {
  if (phase === "ended") {
    return state.engine.kind === "interrupted"
      ? speakReplies(withEngine(state, { kind: "listening" }))
      : stay(state);
  }
  if (state.engine.kind !== "listening") return stay(state);
  return then(silence(state), (next) => stay(withEngine(next, { kind: "interrupted" })));
}

function onRoute(state: VoiceSpeechState, output: string): VoiceSpeechStep {
  const log: VoiceSpeechEffect = { type: "log", line: `[voice] route: ${output}` };
  if (state.interrupt === null) return { state: { ...state, output }, effects: [log] };
  return {
    state: { ...state, output, interrupt: null, volume: 1 },
    effects: [log, { type: "duck", level: 1 }],
  };
}

function onError(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "error" }>,
): VoiceSpeechStep {
  const log: VoiceSpeechEffect = {
    type: "log",
    line: `[voice] ${event.code}: ${event.message}`,
  };
  const live = state.engine.kind === "listening" || state.engine.kind === "interrupted";
  if (event.code !== "engine_restart_failed" || !live) return { state, effects: [log] };
  return then(silence(state), (next) => ({
    state: withEngine(next, { kind: "failed" }),
    effects: [log],
  }));
}

function onMuted(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "muted" }>,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const ducked = state.interrupt !== null;
  const settled = ducked ? { ...state, interrupt: null, volume: 1 } : state;
  return then(withTurn(settled, event, config), (next) => ({
    state: next,
    effects: [
      { type: "setMuted", muted: event.muted },
      ...(ducked ? [{ type: "duck", level: 1 } as const] : []),
    ],
  }));
}

function onVoiceOverAgent(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "vad" }>,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const { interrupt } = state;
  const latest = { speaking: event.speaking, speechMs: event.speechMs, atMs: event.atMs };
  if (event.speaking) {
    if (interrupt !== null) {
      return interrupt.latest.speaking
        ? stay(state)
        : stay({ ...state, interrupt: { ...interrupt, latest, probeToMs: null } });
    }
    const hold = holdable(state, config);
    if (!hold && !config.voiceBargeIn) return stay(state);
    return {
      state: {
        ...state,
        interrupt: {
          heardAtMs: event.atMs,
          speechMs: event.speechMs,
          latest,
          probeToMs: null,
          heard: "",
          firstWordsAtMs: null,
          asks: 0,
          ask: null,
          passed: null,
          hold,
        },
        volume: DUCK_LEVEL,
      },
      effects: [{ type: "duck", level: DUCK_LEVEL }],
    };
  }
  if (interrupt === null || !interrupt.latest.speaking) return stay(state);
  return probe(state, { ...interrupt, latest }, event.speechMs);
}

function onSegment(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "segment" }>,
): VoiceSpeechStep {
  const { live } = state.turn;
  const started: SegmentStart =
    state.interrupt?.speechMs === event.fromMs
      ? "talkOver"
      : live.kind === "speaking" && live.startMs === event.fromMs
        ? "turn"
        : null;
  const drop = started !== null && event.verdict.kind === "judged" && event.verdict.nearSilent;
  const log: VoiceSpeechEffect = {
    type: "log",
    line: nearSilenceLine(event.peak, event.verdict, started, drop),
  };
  if (!drop) return { state, effects: [log] };
  if (started === "talkOver") {
    return {
      state: { ...state, interrupt: null, volume: 1 },
      effects: [log, { type: "duck", level: 1 }],
    };
  }
  return then(
    { state: { ...state, turn: dropLiveTurn(state.turn) }, effects: [log] },
    speakReplies,
  );
}

function probeInterrupt(
  state: VoiceSpeechState,
  atMs: number,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const { interrupt } = state;
  if (interrupt?.hold === true && atMs - interrupt.heardAtMs >= HOLD_CAP_MS) {
    const words = wordCount(interrupt.heard) > 0 && interrupt.heard !== interrupt.passed;
    const outcome = words
      ? "words stop the agent"
      : interrupt.latest.speaking
        ? "no words yet, his voice goes on as his turn"
        : "no words, the agent carries on";
    const why: VoiceSpeechEffect = {
      type: "log",
      line: `[voice] hold capped at ${HOLD_CAP_MS}ms: ${outcome}`,
    };
    if (words) return stopForWords(state, interrupt, atMs, config, why);
    if (!interrupt.latest.speaking) {
      return then({ state, effects: [why] }, (next) => playOn(next, interrupt, atMs, config));
    }
    return then(
      {
        state: { ...state, interrupt: null, volume: 1 },
        effects: [why, { type: "duck", level: 1 }],
      },
      (next) => handOver(next, interrupt, atMs, config),
    );
  }
  if (interrupt?.ask != null && atMs - interrupt.ask.atMs > GATE_TIMEOUT_MS) {
    const log = gateLog(interrupt, interrupt.ask, "timed out", atMs, config);
    const timedOutAsk = { ask: interrupt.ask, interrupt };
    return letThrough({ ...state, timedOutAsk }, interrupt, interrupt.ask, log, atMs, config);
  }
  if (interrupt === null || !interrupt.latest.speaking || interrupt.probeToMs !== null) {
    return stay(state);
  }
  const onFor = atMs - interrupt.latest.atMs;
  if (onFor < INTERRUPT_CONFIRM_MS) return stay(state);
  return probe(state, interrupt, interrupt.latest.speechMs + config.vad.minSpeechMs + onFor);
}

function probe(state: VoiceSpeechState, interrupt: Interrupt, toMs: number): VoiceSpeechStep {
  return {
    state: { ...state, interrupt: { ...interrupt, probeToMs: toMs } },
    effects: [
      {
        type: "probe",
        fromMs: interrupt.speechMs - PRE_ROLL_MS,
        toMs,
        speechMs: interrupt.speechMs,
      },
    ],
  };
}

function onProbed(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "probed" }>,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const { interrupt } = state;
  if (
    interrupt === null ||
    interrupt.speechMs !== event.speechMs ||
    interrupt.probeToMs !== event.toMs
  ) {
    return stay(state);
  }
  const words = /\w/.test(event.text);
  if (!state.gate) {
    if (words) {
      return stopForWords(state, interrupt, event.atMs, config, {
        type: "log",
        line: "[voice] gate not ready: words stop the agent",
      });
    }
    return interrupt.latest.speaking ? stay(state) : playOn(state, interrupt, event.atMs, config);
  }
  return judge(
    {
      ...state,
      interrupt: {
        ...interrupt,
        probeToMs: null,
        heard: event.text.trim(),
        firstWordsAtMs: interrupt.firstWordsAtMs ?? (words ? event.atMs : null),
      },
    },
    event.atMs,
    config,
  );
}

function judge(state: VoiceSpeechState, atMs: number, config: VoiceSpeechConfig): VoiceSpeechStep {
  const interrupt = state.interrupt!;
  const ended = !interrupt.latest.speaking && interrupt.probeToMs === null;
  const count = wordCount(interrupt.heard);
  if (interrupt.ask !== null) return stay(state);
  if (count === 0 || interrupt.heard === interrupt.passed) {
    return ended ? playOn(state, interrupt, atMs, config) : stay(state);
  }
  if (count < 2 && !ended) return stay(state);
  const ask: GateAsk = {
    id: `${interrupt.speechMs}:${interrupt.asks + 1}`,
    heard: interrupt.heard,
    atMs,
  };
  return {
    state: { ...state, interrupt: { ...interrupt, asks: interrupt.asks + 1, ask } },
    effects: [
      {
        type: "askGate",
        id: ask.id,
        heard: ask.heard,
        agentSaid: agentSaying(state),
        endsCall: state.ending.kind === "goodbye",
        fromMs: interrupt.speechMs,
      },
    ],
  };
}

function onGated(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "gated" }>,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const { interrupt, timedOutAsk } = state;
  if (timedOutAsk?.ask.id === event.id) {
    return onLateVerdict({ ...state, timedOutAsk: null }, timedOutAsk, event, config);
  }
  const ask = interrupt?.ask;
  if (interrupt == null || ask == null || ask.id !== event.id) return stay(state);
  const outcome = event.verdict ?? `failed (${event.detail})`;
  const log = gateLog(interrupt, ask, outcome, event.atMs, config);
  if (event.verdict === "stop") return stopForWords(state, interrupt, event.atMs, config, log);
  return letThrough(state, interrupt, ask, log, event.atMs, config);
}

function onLateVerdict(
  state: VoiceSpeechState,
  late: NonNullable<VoiceSpeechState["timedOutAsk"]>,
  event: Extract<VoiceSpeechEvent, { type: "gated" }>,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const log = gateLog(
    late.interrupt,
    late.ask,
    `${event.verdict ?? "failed"} (late)`,
    event.atMs,
    config,
  );
  if (event.verdict !== "stop") return { state, effects: [log] };
  if (state.interrupt !== null) {
    return stopForWords(state, state.interrupt, event.atMs, config, log);
  }
  if (!isSpeaking(state.queue)) return { state, effects: [log] };
  const { passed } = late.interrupt;
  const asides = state.asides.filter((aside) => aside !== passed);
  return stopForWords({ ...state, asides }, late.interrupt, event.atMs, config, log);
}

function letThrough(
  state: VoiceSpeechState,
  interrupt: Interrupt,
  ask: GateAsk,
  log: VoiceSpeechEffect,
  atMs: number,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  return then(
    {
      state: { ...state, interrupt: { ...interrupt, ask: null, passed: ask.heard } },
      effects: [log],
    },
    (next) => judge(next, atMs, config),
  );
}

function stopForWords(
  state: VoiceSpeechState,
  interrupt: Interrupt,
  atMs: number,
  config: VoiceSpeechConfig,
  why: VoiceSpeechEffect,
): VoiceSpeechStep {
  const { pending } = state;
  const stopped =
    interrupt.hold && pending !== null && pending.kind !== "recalled"
      ? recall({ ...state, interrupt: null }, pending, atMs)
      : stopSpeaking(state, STOP_FADE_MS);
  return then(
    {
      ...stopped,
      effects: [
        ...stopped.effects,
        why,
        interruptLog(interrupt, state.output, "stop", atMs, config),
      ],
    },
    (next) => handOver(next, interrupt, atMs, config),
  );
}

function playOn(
  state: VoiceSpeechState,
  interrupt: Interrupt,
  atMs: number,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const passed = interrupt.passed;
  const timedOutAsk =
    state.timedOutAsk?.interrupt.speechMs === interrupt.speechMs
      ? { ...state.timedOutAsk, interrupt }
      : state.timedOutAsk;
  return {
    state: {
      ...state,
      interrupt: null,
      timedOutAsk,
      volume: 1,
      asides: passed === null ? state.asides : [...state.asides, passed],
    },
    effects: [
      { type: "duck", level: 1 },
      interruptLog(interrupt, state.output, passed === null ? "no words" : "go", atMs, config),
    ],
  };
}

function gateLog(
  interrupt: Interrupt,
  ask: GateAsk,
  outcome: string,
  atMs: number,
  config: VoiceSpeechConfig,
): VoiceSpeechEffect {
  const onsetMs = interrupt.heardAtMs - config.vad.minSpeechMs;
  const after = (ms: number | null) => (ms === null ? "-" : `+${Math.round(ms - onsetMs)}ms`);
  return {
    type: "log",
    line:
      `[voice] gate ${outcome} on "${ask.heard}" from speech onset: duck ${after(interrupt.heardAtMs)}, ` +
      `first words ${after(interrupt.firstWordsAtMs)}, asked ${after(ask.atMs)}, ` +
      `answer ${after(atMs)} (${Math.round(atMs - ask.atMs)}ms)`,
  };
}

function agentSaying(state: VoiceSpeechState): string {
  const head = state.queue.sent[0];
  if (head === undefined) return "";
  const shown = state.shown.get(replyOf(head.id));
  const text = shown?.kind === "spoken" ? shown.text : head.text;
  return text.split(/\s+/).filter(Boolean).slice(-AGENT_SAID_WORDS).join(" ");
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => /\w/.test(word)).length;
}

function handOver(
  state: VoiceSpeechState,
  interrupt: Interrupt,
  atMs: number,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const started = withTurn(
    state,
    { type: "vad", speaking: true, speechMs: interrupt.speechMs, atMs },
    config,
  );
  const { latest } = interrupt;
  if (latest.speaking) return started;
  return then(started, (next) => withTurn(next, { type: "vad", ...latest }, config));
}

function stopSpeaking(state: VoiceSpeechState, fadeMs: number): VoiceSpeechStep {
  return {
    state: { ...state, queue: bargeIn(state.queue).queue, interrupt: null },
    effects: [{ type: "stopSpeech", fadeMs }],
  };
}

function silence(state: VoiceSpeechState): VoiceSpeechStep {
  const quiet = { ...state, turn: dropLiveTurn(state.turn) };
  return isSpeaking(state.queue) ? stopSpeaking(quiet, 0) : stay(quiet);
}

function withTurn(
  state: VoiceSpeechState,
  event: TurnEvent,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const step = stepTurn(state.turn, event, config);
  if (step.state === state.turn && step.effects.length === 0) return stay(state);
  let result: VoiceSpeechStep = { state: { ...state, turn: step.state }, effects: [] };
  for (const effect of step.effects) {
    result = then(result, (next) => onTurnEffect(next, effect, event.atMs, config));
  }
  return isTurnOpen(state.turn) && !isTurnOpen(result.state.turn)
    ? then(result, speakReplies)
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
      const words = [recalled?.words ?? "", effect.text].filter((part) => part !== "").join(" ");
      if (words === "") {
        const unheard = timing !== null && timing.turn === effect.turn;
        return {
          state: { ...state, timing: unheard ? null : timing },
          effects: unheard ? [timingLog(timing, "no words")] : [],
        };
      }
      if (hasLiveTurn(state.turn)) {
        const messageId = recalled?.messageId ?? effect.messageId;
        return {
          state: { ...state, timing, pending: { kind: "recalled", words, messageId } },
          effects: [
            { type: "log", line: "[voice] Amar went on before his line went out: held it" },
          ],
        };
      }
      return sendLine(
        { ...state, timing },
        { words, messageId: effect.messageId },
        recalled,
        effect.text === "" ? ", alone: no new words" : " with his new words",
      );
    }
  }
}

function sendLine(
  state: VoiceSpeechState,
  line: Line,
  recalled: Line | null,
  how: string,
): VoiceSpeechStep {
  const run = recalled === null ? undefined : runOf(state, recalled.messageId);
  const { state: told, note } = takeVoiceNote(withHeldRepliesUnheard(state), run);
  return {
    state: {
      ...told,
      own: { text: line.words, messageId: line.messageId },
      pending: { kind: "sent", ...line },
    },
    effects: [
      {
        type: "send",
        text: note === null ? line.words : `${note}\n\n${line.words}`,
        messageId: line.messageId,
      },
      ...(recalled === null
        ? []
        : [{ type: "log", line: `[voice] recalled line goes out again${how}` } as const]),
    ],
  };
}

function resendStranded(step: VoiceSpeechStep): VoiceSpeechStep {
  const { pending, turn } = step.state;
  if (pending?.kind !== "recalled" || isTurnOpen(turn)) return step;
  return then(step, (state) =>
    sendLine(
      state,
      { words: pending.words, messageId: `${pending.messageId}:again` },
      pending,
      ", alone: his turn was dropped",
    ),
  );
}

function takeVoiceNote(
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

function deliverNews(state: VoiceSpeechState): VoiceSpeechStep {
  if (state.ending.kind === "ended") return stay(state);
  const busy =
    isTurnOpen(state.turn) ||
    state.interrupt !== null ||
    isSpeaking(state.queue) ||
    state.own !== null ||
    state.agentWorking ||
    state.replies.some((reply) => reply.streaming);
  return state.news.length === 0 || busy ? stay(state) : sendNews(state);
}

function sendNews(state: VoiceSpeechState): VoiceSpeechStep {
  const told = takeVoiceNote(state);
  const text = [told.note, ...state.news].filter((part) => part !== null).join("\n\n");
  return {
    state: { ...told.state, news: [] },
    effects: [
      { type: "news", text },
      {
        type: "log",
        line: `[voice] Home's news to the agent${told.note === null ? "" : ", with what Amar missed"}`,
      },
    ],
  };
}

function withHeldRepliesUnheard(state: VoiceSpeechState): VoiceSpeechState {
  return markUnheard(state, state.replies);
}

function markUnheard(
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

function onSent(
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

function noteFirstText(state: VoiceSpeechState, atMs: number): VoiceSpeechState {
  const timing = state.timing;
  if (timing === null || timing.repliesBefore === null || timing.replyId !== null) return state;
  const before = timing.repliesBefore;
  const reply = state.replies.find(
    (candidate) => !before.has(candidate.id) && /\w/.test(candidate.text),
  );
  if (reply === undefined) return state;
  return { ...state, timing: { ...timing, replyId: reply.id, firstTextMs: atMs } };
}

function noteGoodbye(state: VoiceSpeechState): VoiceSpeechState {
  if (state.ending.kind === "ended") return state;
  const replyId = amarAhead(state) ? null : goodbyeReply(state.replies);
  const current = state.ending.kind === "goodbye" ? state.ending.replyId : null;
  if (replyId === current) return state;
  return { ...state, ending: replyId === null ? OPEN : { kind: "goodbye", replyId } };
}

function onPlaybackEvent(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "playback" }>,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const item = state.queue.sent.find((candidate) => candidate.id === event.id);
  const { pending } = state;
  const heard =
    event.state === "started" && pending?.kind === "sent"
      ? {
          ...state,
          pending: runOpen(state, pending.messageId)
            ? { ...pending, kind: "playing" as const }
            : null,
        }
      : state;
  const revealed = item === undefined ? heard : reveal(heard, item, event.state);
  const timing = revealed.timing;
  if (
    event.state === "started" &&
    timing !== null &&
    timing.replyId !== null &&
    event.id.startsWith(`${timing.replyId}:`)
  ) {
    return {
      state: { ...revealed, timing: null },
      effects: [timingLog(timing, event.atMs)],
    };
  }
  const step = onPlayback(revealed.queue, event);
  if (step.queue === revealed.queue) return stay(revealed);
  const next: VoiceSpeechStep = {
    state: { ...revealed, queue: step.queue },
    effects: step.speak.map((item) => ({ type: "speak", id: item.id, text: item.text })),
  };
  return isSpeaking(step.queue)
    ? next
    : then(next, (done) => afterSpeech(done, event.atMs, config));
}

function onSpeakFailed(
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

function reveal(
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

function allPlayed(progress: ReplyProgress): boolean {
  return progress.done && progress.played === progress.spoken;
}

function afterSpeech(
  state: VoiceSpeechState,
  atMs: number,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const { interrupt } = state;
  if (interrupt === null || interrupt.hold) return stay(state);
  const allPassed =
    interrupt.passed === interrupt.heard &&
    !interrupt.latest.speaking &&
    interrupt.probeToMs === null;
  if (allPassed) return playOn(state, interrupt, atMs, config);
  return then(
    {
      state: { ...state, interrupt: null },
      effects: [interruptLog(interrupt, state.output, "end", atMs, config)],
    },
    (next) => handOver(next, interrupt, atMs, config),
  );
}

function holdable(state: VoiceSpeechState, config: VoiceSpeechConfig): boolean {
  if (isTurnOpen(state.turn)) return false;
  const { pending } = state;
  if (pending?.kind === "sent") return true;
  return pending?.kind === "playing" && (config.voiceBargeIn || !isSpeaking(state.queue));
}

function recall(state: VoiceSpeechState, line: Pending, atMs: number): VoiceSpeechStep {
  const quiet = isSpeaking(state.queue) ? stopSpeaking(state, STOP_FADE_MS) : stay(state);
  const when =
    line.kind === "playing" ? "while the agent's run was still going" : "before the reply played";
  return then(quiet, (next) =>
    then(
      {
        state: dropStoppedReplies({
          ...next,
          pending: { kind: "recalled", words: line.words, messageId: line.messageId },
          stopped: [...next.stopped, { messageId: line.messageId, asked: null, asks: 0 }],
        }),
        effects: [{ type: "log", line: `[voice] Amar went on ${when}: recalled his line` }],
      },
      (recalled) => stopRuns(recalled, atMs),
    ),
  );
}

function stopRuns(state: VoiceSpeechState, atMs: number): VoiceSpeechStep {
  const effects: VoiceSpeechEffect[] = [];
  const stopped = state.stopped.map((stop) => {
    const run = runOf(state, stop.messageId);
    if (run === undefined || !OPEN_RUN.has(run.status)) return stop;
    const fresh = stop.asked === null || run.status !== stop.asked.status;
    if (!fresh && !retryDue(stop, atMs)) return stop;
    const asks = fresh ? 1 : stop.asks + 1;
    const again = asks === 1 ? "" : `, ask ${asks} of ${MAX_STOP_ASKS}`;
    effects.push(
      { type: "stopRun", runId: run.id, queued: run.status === "queued" },
      { type: "log", line: `[voice] stopping the recalled line's run (${run.status}${again})` },
    );
    return { ...stop, asked: { status: run.status, atMs, refused: false }, asks };
  });
  return effects.length === 0 ? stay(state) : { state: { ...state, stopped }, effects };
}

function onStopAnswered(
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
    stop.asks < MAX_STOP_ASKS &&
    atMs - stop.asked.atMs >= STOP_RETRY_MS
  );
}

function awaitingRetry(state: VoiceSpeechState, stop: Stop): boolean {
  return (
    stop.asked?.refused === true && stop.asks < MAX_STOP_ASKS && runOpen(state, stop.messageId)
  );
}

const OPEN_RUN: ReadonlySet<OrchestrationV2RunStatus> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

function settlePending(state: VoiceSpeechState): VoiceSpeechState {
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

function runOpen(state: VoiceSpeechState, messageId: string): boolean {
  const run = runOf(state, messageId);
  return run !== undefined && OPEN_RUN.has(run.status);
}

function dropStoppedReplies(state: VoiceSpeechState): VoiceSpeechState {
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

function speakReplies(state: VoiceSpeechState): VoiceSpeechStep {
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

function replyOf(id: string): string {
  return id.slice(0, id.lastIndexOf(":"));
}

function check(state: VoiceSpeechState): VoiceSpeechStep {
  return { state: withEngine(state, { kind: "checking" }), effects: [{ type: "checkModels" }] };
}

function download(state: VoiceSpeechState): VoiceSpeechStep {
  return {
    state: withEngine(state, { kind: "downloading", fraction: 0 }),
    effects: [{ type: "download" }],
  };
}

function start(state: VoiceSpeechState): VoiceSpeechStep {
  return { state: withEngine(state, { kind: "starting" }), effects: [{ type: "start" }] };
}

function withEngine(state: VoiceSpeechState, engine: VoiceEngineStatus): VoiceSpeechState {
  return { ...state, engine };
}

function then(
  step: VoiceSpeechStep,
  next: (state: VoiceSpeechState) => VoiceSpeechStep,
): VoiceSpeechStep {
  const after = next(step.state);
  return { state: after.state, effects: [...step.effects, ...after.effects] };
}

function stay(state: VoiceSpeechState): VoiceSpeechStep {
  return { state, effects: [] };
}
