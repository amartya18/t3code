import { dropLiveTurn, PRE_ROLL_MS, type TurnEvent } from "./endOfTurn";
import { nearSilenceLine, type SegmentStart } from "./noiseFloor";
import { isSpeaking } from "./speechQueue";
import type {
  VoiceSpeechConfig,
  VoiceSpeechEffect,
  VoiceSpeechEvent,
  VoiceSpeechState,
  VoiceSpeechStep,
} from "./voiceSpeech";
import { holdable, recall, withTurn } from "./voiceSpeechLine";
import { interruptLog } from "./voiceSpeechLog";
import { replyOf, speakReplies, STOP_FADE_MS, stopSpeaking } from "./voiceSpeechReplies";
import { andThen, stay } from "./voiceSpeechStep";

type VadReport = Omit<Extract<TurnEvent, { type: "vad" }>, "type">;

export interface GateAsk {
  readonly id: string;
  readonly heard: string;
  readonly atMs: number;
}

export interface Interrupt {
  /** When JS heard it start. */
  readonly heardAtMs: number;
  /** Engine time it really started, where his turn begins if it stops the agent. */
  readonly speechMs: number;
  readonly latest: VadReport;
  /** The end of the audio Parakeet is checking for words, which its answer must match. */
  readonly probeToMs: number | null;
  readonly heard: string;
  readonly firstWordsAtMs: number | null;
  readonly asks: number;
  readonly ask: GateAsk | null;
  readonly passed: string | null;
  readonly hold: boolean;
}

const DUCK_LEVEL = 0.25;

const INTERRUPT_CONFIRM_MS = 250;

const GATE_TIMEOUT_MS = 1_500;

const AGENT_SAID_WORDS = 25;

const HOLD_CAP_MS = 3_000;

export function onVoiceOverAgent(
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

export function onSegment(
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
  return andThen(
    { state: { ...state, turn: dropLiveTurn(state.turn) }, effects: [log] },
    speakReplies,
  );
}

export function probeInterrupt(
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
      return andThen({ state, effects: [why] }, (next) => playOn(next, interrupt, atMs, config));
    }
    return andThen(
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

export function onProbed(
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

export function onGated(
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
  return andThen(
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
  return andThen(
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
  return andThen(started, (next) => withTurn(next, { type: "vad", ...latest }, config));
}

export function afterSpeech(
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
  return andThen(
    {
      state: { ...state, interrupt: null },
      effects: [interruptLog(interrupt, state.output, "end", atMs, config)],
    },
    (next) => handOver(next, interrupt, atMs, config),
  );
}
