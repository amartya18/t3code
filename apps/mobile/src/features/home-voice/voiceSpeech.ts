import type { OrchestrationV2RunStatus } from "@t3tools/contracts";

import type { VoiceModelPart } from "../../../modules/t3-voice-mode";
import { goodbyeReply } from "./endCall";
import {
  INITIAL_TURN_STATE,
  isTurnOpen,
  type TurnConfig,
  type TurnEffect,
  type TurnEvent,
  type TurnState,
} from "./endOfTurn";
import type { SegmentVerdict } from "./noiseFloor";
import {
  bargeIn,
  EMPTY_SPEECH_QUEUE,
  isSpeaking,
  onPlayback,
  type SpeechQueue,
} from "./speechQueue";
import {
  LINK_ONLINE,
  noticeLinkLost,
  onConnection,
  type Notice,
  type VoiceLink,
} from "./voiceLink";
import {
  check,
  download,
  onError,
  onInterruption,
  onModels,
  onMuted,
  onRoute,
  start,
  withEngine,
} from "./voiceSpeechEngine";
import {
  afterSpeech,
  onGated,
  onProbed,
  onSegment,
  onVoiceOverAgent,
  probeInterrupt,
  type GateAsk,
  type Interrupt,
} from "./voiceSpeechInterrupt";
import {
  awaitingRetry,
  dropStoppedReplies,
  holdable,
  onSent,
  onStopAnswered,
  resendStranded,
  runOpen,
  settlePending,
  stopRuns,
  syncHold,
  withTurn,
  type Pending,
  type Stop,
} from "./voiceSpeechLine";
import { timingLog, type TurnTiming } from "./voiceSpeechLog";
import {
  allPlayed,
  onSpeakFailed,
  reveal,
  showAll,
  showUnheard,
  speakNotices,
  speakReplies,
  stopSpeaking,
  takeVoiceNote,
  WHOLE,
  type ReplyProgress,
} from "./voiceSpeechReplies";
import { andThen, stay } from "./voiceSpeechStep";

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

export interface OwnLine {
  readonly text: string;
  readonly messageId: string;
}

export type ReplyShown =
  | { readonly kind: "spoken"; readonly text: string }
  | { readonly kind: "whole" }
  | { readonly kind: "cut"; readonly heard: number };

type CallEnding =
  | { readonly kind: "open" }
  | { readonly kind: "goodbye"; readonly replyId: string }
  | { readonly kind: "ended" };

const OPEN: CallEnding = { kind: "open" };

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
}

export type VoiceSpeechConfig = TurnConfig;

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
};

/** Longer than any one chunk takes to synthesize and play, so only a lost playback event trips it. */
const SPEECH_STALL_MS = 30_000;

/** `opener` is spoken first, once; a reopened session has already said it. */
export function openVoiceSpeech(
  previous: VoiceSpeechState | null,
  opener: Notice | null = null,
): VoiceSpeechStep {
  const state =
    previous === null
      ? { ...INITIAL, notices: opener === null ? [] : [opener] }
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
    INITIAL,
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
    andThen(
      hangUpAfterGoodbye(shown === step.state ? step : { ...step, state: shown }),
      deliverNews,
    ),
    state,
  );
}

function resumeAfterHold(step: VoiceSpeechStep, before: VoiceSpeechState): VoiceSpeechStep {
  return before.interrupt !== null && step.state.interrupt === null
    ? andThen(step, speakReplies)
    : step;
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

function stepWatched(
  state: VoiceSpeechState,
  event: VoiceSpeechEvent,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const ticking = event.type === "tick" && isSpeaking(state.queue);
  if (
    ticking &&
    state.speechMovedAtMs !== null &&
    event.atMs - state.speechMovedAtMs > SPEECH_STALL_MS
  ) {
    return andThen(stopSpeaking(state, 0), (next) => ({
      state: next,
      effects: [{ type: "log", line: "[voice] speech stalled with no playback event; dropped it" }],
    }));
  }
  const watched =
    ticking && state.speechMovedAtMs === null ? { ...state, speechMovedAtMs: event.atMs } : state;
  const step = andThen(stepSpeech(watched, event, config), speakNotices);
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
      return andThen(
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
      return andThen(
        andThen(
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
      return state.interrupt !== null || isSpeaking(state.queue) || holdable(state)
        ? onVoiceOverAgent(state, event)
        : withTurn(state, event, config);
    case "scored":
    case "transcribed":
      return withTurn(state, event, config);
    case "probed":
      return onProbed(state, event, config);
    case "playback":
      return onPlaybackEvent(state, event, config);
    case "speakFailed":
      return andThen(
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
      return andThen(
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
    : andThen(next, (done) => afterSpeech(done, event.atMs, config));
}
