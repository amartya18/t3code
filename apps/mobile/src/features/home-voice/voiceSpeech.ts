import type { VoiceModelPart } from "../../../modules/t3-voice-mode";
import { goodbyeReply, withoutEndCall } from "./endCall";
import {
  dropLiveTurn,
  INITIAL_TURN_STATE,
  isTurnOpen,
  PRE_ROLL_MS,
  stepTurn,
  type TurnConfig,
  type TurnEffect,
  type TurnEvent,
  type TurnState,
} from "./endOfTurn";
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

/** A short sound for what Home is doing, in place of the agent saying it. */
export type VoiceCue = "sent" | "answered";

export interface AgentReply {
  readonly id: string;
  readonly text: string;
  readonly streaming: boolean;
}

/** Kept until the thread has it. */
export interface OwnLine {
  readonly text: string;
  /** The outbox, then the thread, hold the line under this id. */
  readonly messageId: string;
}

/**
 * How much of a reply the transcript shows: the chunks that started playing, or all of it.
 * `cut` shows all of it, marking all but the first `heard` chunks, which played to the end, as unheard.
 */
export type ReplyShown =
  | { readonly kind: "spoken"; readonly text: string }
  | { readonly kind: "whole" }
  | { readonly kind: "cut"; readonly heard: number };

const WHOLE: ReplyShown = { kind: "whole" };

interface ReplyProgress {
  readonly spoken: number;
  /** Chunks that played to the end; once every chunk of a finished reply has, it shows whole. */
  readonly played: number;
  /** The queue revision when its first chunk was queued; an interrupt makes the rest stale. */
  readonly revision: number;
  /** Complete and fully queued, so later thread updates skip it. */
  readonly done: boolean;
}

/** The call ends after the agent's goodbye to Amar has played. */
type CallEnding =
  | { readonly kind: "open" }
  | { readonly kind: "goodbye"; readonly replyId: string }
  | { readonly kind: "ended" };

const OPEN: CallEnding = { kind: "open" };

type VadReport = Omit<Extract<TurnEvent, { type: "vad" }>, "type">;

/** A voice that started over the agent: the agent ducks, and stops only once Parakeet hears words in it. */
interface Interrupt {
  /** When JS heard it start, for the dev log. */
  readonly heardAtMs: number;
  /** Engine time it really started, where the user's turn begins if it stops the agent. */
  readonly speechMs: number;
  /** The detector's latest report on the voice: on since, or ended at, `speechMs`. */
  readonly latest: VadReport;
  /** The end of the audio Parakeet is checking for words, which its answer must match. */
  readonly probeToMs: number | null;
}

export interface VoiceSpeechState {
  readonly engine: VoiceEngineStatus;
  readonly turn: TurnState;
  readonly interrupt: Interrupt | null;
  readonly queue: SpeechQueue;
  readonly volume: number;
  readonly own: OwnLine | null;
  readonly replies: ReadonlyArray<AgentReply>;
  readonly progress: ReadonlyMap<string, ReplyProgress>;
  readonly shown: ReadonlyMap<string, ReplyShown>;
  /** Cut replies the agent has already been told about. */
  readonly reported: ReadonlySet<string>;
  /** Cues waiting for a quiet moment to play. */
  readonly cues: ReadonlyArray<VoiceCue>;
  readonly link: VoiceLink;
  /** Notices waiting, like replies, for Amar's turn to end. */
  readonly notices: ReadonlyArray<Notice>;
  readonly ending: CallEnding;
  readonly timing: TurnTiming | null;
  /** When the speech queue last moved, or null until the next tick stamps it. */
  readonly speechMovedAtMs: number | null;
  /** The engine's audio output, such as `Receiver` or `Speaker`, for the dev log. */
  readonly output: string | null;
  readonly fillersSaidPerStage: ReadonlyArray<number>;
  readonly fillerBeatUntilMs: number | null;
}

/** A word the voice says while the agent's answer has no words yet. */
export interface ThinkingFiller {
  readonly afterSpeechEndMs: number;
  readonly pool: ReadonlyArray<string>;
}

export const THINKING_FILLERS: ReadonlyArray<ThinkingFiller> = [
  { afterSpeechEndMs: 2_500, pool: ["Okay.", "Right.", "Sure."] },
  { afterSpeechEndMs: 6_000, pool: ["One moment.", "Bear with me."] },
];

const FILLER_BEAT_MS = 400;

export interface VoiceSpeechConfig extends TurnConfig {
  /** Off without echo cancellation, where the mic hears the agent's own voice. */
  readonly voiceBargeIn: boolean;
  /** Empty when the fillers are switched off. */
  readonly fillers: ReadonlyArray<ThinkingFiller>;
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
  | { readonly type: "cue"; readonly sound: VoiceCue }
  | { readonly type: "connection"; readonly online: boolean; readonly atMs: number }
  | { readonly type: "error"; readonly code: string; readonly message: string }
  | TurnEvent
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
      readonly atMs: number;
    };

export type VoiceSpeechEffect =
  | { readonly type: "checkModels" }
  | { readonly type: "download" }
  | { readonly type: "start" }
  | { readonly type: "setMuted"; readonly muted: boolean }
  | Extract<TurnEffect, { type: "scoreTurn" | "transcribe" }>
  /** Transcribes an interrupt's audio to learn whether it has words; answered with `probed`. */
  | {
      readonly type: "probe";
      readonly fromMs: number;
      readonly toMs: number;
      readonly speechMs: number;
    }
  | { readonly type: "send"; readonly text: string; readonly messageId: string }
  | { readonly type: "speak"; readonly id: string; readonly text: string }
  | { readonly type: "stopSpeech"; readonly fadeMs: number }
  | { readonly type: "duck"; readonly level: number }
  | { readonly type: "chime"; readonly sound: VoiceCue }
  /** The mic just started hearing Amar: the call's only cue, since it opens silent. */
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
  queue: EMPTY_SPEECH_QUEUE,
  volume: 1,
  own: null,
  replies: [],
  progress: new Map(),
  shown: new Map(),
  reported: new Set(),
  cues: [],
  link: LINK_ONLINE,
  notices: [],
  ending: OPEN,
  timing: null,
  speechMovedAtMs: null,
  output: null,
  fillersSaidPerStage: [],
  fillerBeatUntilMs: null,
};

/** Longer than any one chunk takes to synthesize and play, so only a lost playback event trips it. */
const SPEECH_STALL_MS = 30_000;

const DUCK_LEVEL = 0.25;
const STOP_FADE_MS = 80;
/** A voice still on this long after the detector reported it is checked for words. */
const INTERRUPT_CONFIRM_MS = 250;

/** Share of the whole download each model takes, downloaded in this order. */
const DOWNLOAD_SHARE: Record<VoiceModelPart, readonly [number, number]> = {
  vad: [0, 0.005],
  asr: [0.005, 0.845],
  turn: [0.845, 0.87],
  tts: [0.87, 1],
};

/**
 * A fresh engine for the session. `previous` is this session's state from before a remount:
 * what was already spoken stays spoken, and nothing it had queued plays.
 */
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
        };
  return { state: showUnheard(state), effects: [{ type: "checkModels" }] };
}

export function stepVoiceSpeech(
  state: VoiceSpeechState,
  event: VoiceSpeechEvent,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const step = stepWatched(state, event, config);
  const shown = speechOff(step.state.engine) ? showAll(step.state) : showUnheard(step.state);
  return hangUpAfterGoodbye(playCues(shown === step.state ? step : { ...step, state: shown }));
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

/** Held cues play once nothing else is: no speech, no turn, no voice over the agent. */
function playCues(step: VoiceSpeechStep): VoiceSpeechStep {
  const { state } = step;
  const quiet =
    state.engine.kind === "listening" &&
    state.queue.sent.length === 0 &&
    state.queue.waiting.length === 0 &&
    !isTurnOpen(state.turn) &&
    state.interrupt === null;
  if (state.cues.length === 0 || !quiet) return step;
  return {
    state: { ...state, cues: [] },
    effects: [...step.effects, ...state.cues.map((sound) => ({ type: "chime", sound }) as const)],
  };
}

/** Hangs up once the goodbye has played, or at once when the voice can't play it. Amar talking keeps the call. */
function hangUpAfterGoodbye(step: VoiceSpeechStep): VoiceSpeechStep {
  const { state } = step;
  if (state.ending.kind !== "goodbye") return step;
  if (amarAhead(state)) return { ...step, state: { ...state, ending: OPEN } };
  const progress = state.progress.get(state.ending.replyId);
  if (!speechOff(state.engine) && (progress === undefined || !allPlayed(progress))) return step;
  return {
    state: { ...state, ending: { kind: "ended" } },
    effects: [...step.effects, { type: "hangUp" }],
  };
}

/** Amar is talking, or said something the thread doesn't have yet. */
function amarAhead(state: VoiceSpeechState): boolean {
  return isTurnOpen(state.turn) || state.own !== null;
}

/** The engine won't voice replies now, so the transcript is the only way to get them. */
function speechOff(engine: VoiceEngineStatus): boolean {
  return engine.kind !== "checking" && engine.kind !== "starting" && engine.kind !== "listening";
}

/** A reply whose rest was dropped is cut where its playback stopped. */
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
    case "connection": {
      const linked = onConnection(state, event.online, event.atMs);
      return stay(event.online ? linked : withFillersDone(linked, config));
    }
    case "cue": {
      const answered = withFillersDone(state, config);
      return answered.cues.includes(event.sound)
        ? stay(answered)
        : stay({ ...answered, cues: [...answered.cues, event.sound] });
    }
    case "error":
      return onError(state, event);
    case "muted":
      return onMuted(state, event, config);
    case "tick":
      return then(
        probeInterrupt(
          state.engine.kind === "listening" ? noticeLinkLost(state, event.atMs) : state,
          event.atMs,
          config,
        ),
        (next) =>
          then(withTurn(next, event, config), (turned) =>
            turned.fillerBeatUntilMs !== null && event.atMs >= turned.fillerBeatUntilMs
              ? speakReplies({ ...turned, fillerBeatUntilMs: null })
              : speakFiller(turned, event.atMs, config),
          ),
      );
    case "vad":
      return isSpeaking(state.queue)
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
      return speakReplies(
        noteGoodbye(
          noteFirstText(
            {
              ...state,
              replies: event.replies,
              own:
                state.own !== null && event.userMessageIds.has(state.own.messageId)
                  ? null
                  : state.own,
            },
            event.atMs,
          ),
        ),
      );
  }
}

export function needsTicks(state: VoiceSpeechState, config: VoiceSpeechConfig): boolean {
  return (
    state.turn.live.kind === "paused" ||
    isSpeaking(state.queue) ||
    state.link.kind === "lost" ||
    state.fillerBeatUntilMs !== null ||
    fillerAhead(state, config)
  );
}

/** The agent's answer has no words yet, and a filler stage is still to come. */
function fillerAhead(state: VoiceSpeechState, config: VoiceSpeechConfig): boolean {
  const { timing } = state;
  return (
    timing !== null &&
    timing.sentMs !== null &&
    timing.replyId === null &&
    timing.fillersPassed < config.fillers.length
  );
}

/** A Home sound answers the turn as much as words do; a lost server means no answer is coming. */
function withFillersDone(state: VoiceSpeechState, config: VoiceSpeechConfig): VoiceSpeechState {
  const { timing } = state;
  if (timing === null || !fillerAhead(state, config)) return state;
  return { ...state, timing: { ...timing, fillersPassed: config.fillers.length } };
}

/** Says a filler only into silence: nothing playing, Amar quiet, the server there. */
function speakFiller(
  state: VoiceSpeechState,
  atMs: number,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const { timing } = state;
  if (timing === null || !fillerAhead(state, config)) return stay(state);
  const quiet =
    state.engine.kind === "listening" &&
    !isTurnOpen(state.turn) &&
    !isSpeaking(state.queue) &&
    state.link.kind === "online";
  if (!quiet) return stay(state);
  const stage = dueStage(timing, atMs, config.fillers);
  if (stage === null) return stay(state);
  const { pool } = config.fillers[stage]!;
  const said = state.fillersSaidPerStage[stage] ?? 0;
  const text = pool[said % pool.length]!;
  const step = enqueue(state.queue, {
    id: `filler:${timing.turn}:${stage}`,
    text,
    source: "filler",
    revision: state.queue.revision,
  });
  const fillersSaidPerStage = [...state.fillersSaidPerStage];
  fillersSaidPerStage[stage] = said + 1;
  const waitedMs = Math.round(atMs - timing.speechEndMs);
  return {
    state: {
      ...state,
      queue: step.queue,
      timing: { ...timing, fillersPassed: stage + 1, fillerAtMs: atMs },
      fillersSaidPerStage,
    },
    effects: [
      ...step.speak.map((item) => ({ type: "speak" as const, id: item.id, text: item.text })),
      { type: "log", line: `[voice] turn ${timing.turn} filler "${text}" at +${waitedMs}ms` },
    ],
  };
}

/** The latest stage due; after a filler, the next waits out the gap between the two stages. */
function dueStage(
  timing: TurnTiming,
  atMs: number,
  fillers: ReadonlyArray<ThinkingFiller>,
): number | null {
  const waitedMs = atMs - timing.speechEndMs;
  const next = fillers[timing.fillersPassed];
  if (next === undefined || next.afterSpeechEndMs > waitedMs) return null;
  if (timing.fillerAtMs !== null) {
    const spacingMs = next.afterSpeechEndMs - fillers[timing.fillersPassed - 1]!.afterSpeechEndMs;
    return atMs - timing.fillerAtMs >= spacingMs ? timing.fillersPassed : null;
  }
  let stage = timing.fillersPassed;
  while ((fillers[stage + 1]?.afterSpeechEndMs ?? Infinity) <= waitedMs) stage += 1;
  return stage;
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

/** A muted mic sends no end to a voice it was hearing, so a duck it started is undone here. */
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
  if (!config.voiceBargeIn) return stay(state);
  const { interrupt } = state;
  const latest = { speaking: event.speaking, speechMs: event.speechMs, atMs: event.atMs };
  if (event.speaking) {
    if (interrupt !== null) {
      return interrupt.latest.speaking
        ? stay(state)
        : stay({ ...state, interrupt: { ...interrupt, latest, probeToMs: null } });
    }
    return {
      state: {
        ...state,
        interrupt: { heardAtMs: event.atMs, speechMs: event.speechMs, latest, probeToMs: null },
        volume: DUCK_LEVEL,
      },
      effects: [{ type: "duck", level: DUCK_LEVEL }],
    };
  }
  if (interrupt === null || !interrupt.latest.speaking) return stay(state);
  return probe(state, { ...interrupt, latest }, event.speechMs);
}

/** A voice still on at the confirm is checked for words in what it has said so far. */
function probeInterrupt(
  state: VoiceSpeechState,
  atMs: number,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const { interrupt } = state;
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

/** Words stop the agent; a voice that ended with none was noise, and the agent plays on. */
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
  if (/\w/.test(event.text)) {
    const stopped = stopSpeaking(state, STOP_FADE_MS);
    return then(
      {
        ...stopped,
        effects: [
          ...stopped.effects,
          interruptLog(interrupt, state.output, "stop", event.atMs, config),
        ],
      },
      (next) => handOver(next, interrupt, event.atMs, config),
    );
  }
  if (interrupt.latest.speaking) return stay(state);
  return {
    state: { ...state, interrupt: null, volume: 1 },
    effects: [
      { type: "duck", level: 1 },
      interruptLog(interrupt, state.output, "no words", event.atMs, config),
    ],
  };
}

/** The interrupt becomes Amar's turn; a voice that already ended goes on to be scored and sent. */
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

/** Drops every queued and playing sentence; later chunks of those replies are stale. */
function stopSpeaking(state: VoiceSpeechState, fadeMs: number): VoiceSpeechStep {
  return {
    state: { ...state, queue: bargeIn(state.queue).queue, interrupt: null },
    effects: [{ type: "stopSpeech", fadeMs }],
  };
}

/** Stops speech and drops the turn in progress, for an audio interruption or a failed engine. */
function silence(state: VoiceSpeechState): VoiceSpeechStep {
  const quiet = { ...state, turn: dropLiveTurn(state.turn) };
  return isSpeaking(state.queue) ? stopSpeaking(quiet, 0) : stay(quiet);
}

/** The user's turn steps; once it no longer holds them, replies that waited for it may play. */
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
            fillersPassed: 0,
            fillerAtMs: null,
          },
        },
        effects: state.timing === null ? [] : [timingLog(state.timing, null)],
      };
    case "heard": {
      const timing =
        state.timing?.turn === effect.turn
          ? { ...state.timing, transcribedMs: atMs }
          : state.timing;
      if (effect.text === "") {
        const unheard = timing !== null && timing.turn === effect.turn;
        return {
          state: { ...state, timing: unheard ? null : timing },
          effects: unheard ? [timingLog(timing, "no words")] : [],
        };
      }
      const cuts = state.replies.flatMap((reply) => {
        const shown = state.shown.get(reply.id);
        return shown?.kind === "cut" && !state.reported.has(reply.id)
          ? [{ id: reply.id, text: reply.text, heard: shown.heard }]
          : [];
      });
      const note = voiceNote(cuts);
      return {
        state: {
          ...state,
          own: { text: effect.text, messageId: effect.messageId },
          timing,
          reported:
            cuts.length === 0
              ? state.reported
              : new Set([...state.reported, ...cuts.map((cut) => cut.id)]),
        },
        effects: [
          {
            type: "send",
            text: note === null ? effect.text : `${note}\n\n${effect.text}`,
            messageId: effect.messageId,
          },
        ],
      };
    }
  }
}

function onSent(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "sent" }>,
): VoiceSpeechStep {
  const failed = !event.ok && state.own?.messageId === event.messageId;
  const next = {
    ...state,
    own: failed ? null : state.own,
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
  const revealed =
    item === undefined
      ? state
      : item.source === "filler"
        ? afterFiller(state, event)
        : reveal(state, item, event.state);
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

/** A chunk that starts playing shows; a reply whose every chunk played shows whole. */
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

/** The agent went quiet under a voice it ducked for: that voice is the user's turn. */
function afterSpeech(
  state: VoiceSpeechState,
  atMs: number,
  config: VoiceSpeechConfig,
): VoiceSpeechStep {
  const { interrupt } = state;
  if (interrupt === null) return stay(state);
  return then(
    {
      state: { ...state, interrupt: null },
      effects: [interruptLog(interrupt, state.output, "end", atMs, config)],
    },
    (next) => handOver(next, interrupt, atMs, config),
  );
}

/** A reply ready as a filler ends waits a beat, so it doesn't run on from the filler. */
function afterFiller(
  state: VoiceSpeechState,
  event: Extract<VoiceSpeechEvent, { type: "playback" }>,
): VoiceSpeechState {
  return event.state === "started"
    ? state
    : { ...state, fillerBeatUntilMs: event.atMs + FILLER_BEAT_MS };
}

function fillerSounding(state: VoiceSpeechState): boolean {
  return (
    state.fillerBeatUntilMs !== null || state.queue.sent.some((item) => item.source === "filler")
  );
}

/** Queues replies in thread order once Amar's turn is over; one he talked over waits, then plays. */
function speakReplies(state: VoiceSpeechState): VoiceSpeechStep {
  if (state.engine.kind !== "listening" || isTurnOpen(state.turn) || fillerSounding(state)) {
    return stay(state);
  }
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
