import type {
  VoiceEngine,
  VoiceEngineConfig,
  VoiceVocabularyTerm,
} from "../../../modules/t3-voice-mode";
import type { VoiceGateAnswer, VoiceGateMicLevel } from "@t3tools/contracts";

import { isTurnOpen } from "./endOfTurn";
import { createNoiseFloor } from "./noiseFloor";
import { isSpeaking } from "./speechQueue";
import type { VoiceChime } from "./voiceChime";
import {
  needsTicks,
  openVoiceSpeech,
  stepVoiceSpeech,
  type VoiceSpeechConfig,
  type VoiceSpeechEffect,
  type VoiceSpeechEvent,
  type VoiceSpeechState,
} from "./voiceSpeech";

const TICK_MS = 100;
/** The engine only sets a volume, so a duck steps there instead of jumping. */
const DUCK_STEPS = 4;
const DUCK_STEP_MS = 20;
/** Dev logs: a JS block this long is logged with the voice step that came just before it. */
const STALL_CHECK_MS = 100;
const STALL_LOG_MS = 250;
const ECHO_TAIL_MS = 500;
const FLOOR_LOG_MS = 10_000;
const SPEAKING_PEAKS_KEPT = 10;

// A hung-up session's stop must finish before the next session starts: native start does not wait for it.
let stopping: Promise<unknown> = Promise.resolve();

export interface VoiceSpeechInputs {
  readonly engineConfig: VoiceEngineConfig;
  readonly config: VoiceSpeechConfig;
  readonly speaker: boolean;
  /** Queues Amar's words in the voice thread under `messageId`. */
  readonly send: (text: string, messageId: string) => Promise<unknown>;
  readonly askGate: (question: {
    readonly heard: string;
    readonly agentSaid: string;
    readonly micLevel: VoiceGateMicLevel | null;
    readonly speakingPeak: number | null;
    readonly endsCall: boolean;
  }) => Promise<VoiceGateAnswer>;
  readonly holdSends: (held: boolean) => Promise<void>;
  /** Queues Home's news for the voice agent. */
  readonly news: (text: string) => Promise<unknown>;
  readonly stopRun: (runId: string, queued: boolean) => Promise<unknown>;
}

export interface VoiceSpeechDriver {
  readonly dispatch: (event: VoiceSpeechEvent) => void;
  readonly update: (inputs: VoiceSpeechInputs) => void;
  readonly dispose: () => void;
}

/** Runs the speech state machine against the engine: its events in, its effects out. */
export function createVoiceSpeechDriver(options: {
  readonly engine: VoiceEngine;
  readonly inputs: VoiceSpeechInputs;
  readonly previous: VoiceSpeechState | null;
  readonly vocabulary: ReadonlyArray<VoiceVocabularyTerm>;
  readonly now: () => number;
  readonly newMessageId: () => string;
  readonly log: (line: string) => void;
  readonly chime: (sound: VoiceChime, soft?: boolean) => Promise<void>;
  readonly onReady: () => void;
  readonly onHangUp: () => void;
  readonly onChange: (state: VoiceSpeechState, config: VoiceSpeechConfig) => void;
}): VoiceSpeechDriver {
  const { engine, now } = options;
  let inputs = options.inputs;
  const openedAt = now();
  const devLog = (line: string) => {
    if (inputs.engineConfig.logStages) options.log(`${sinceOpen(now() - openedAt)} ${line}`);
  };
  let lastStep = { name: "open", atMs: now() };
  let state: VoiceSpeechState;
  let ticker: ReturnType<typeof setInterval> | null = null;
  let volume = 1;
  let ramp: ReturnType<typeof setInterval> | null = null;
  let disposed = false;
  let wentLive = false;
  let speechLevels: Array<number> | null = null;
  let speechLevelSubscription: { remove: () => void } | null = null;
  const speakingPeaks: Array<number> = [];
  const noiseFloor = createNoiseFloor();
  let voiceOn = false;
  let segmentFromMs = 0;
  let segmentOverAgent = false;
  let agentSoundAt = Number.NEGATIVE_INFINITY;
  let floorLoggedAt = Number.NEGATIVE_INFINITY;
  /** The mic's levels while Amar talks over the agent, for the gate. */
  let interruptLevels: Array<{ readonly level: number; readonly atMs: number }> = [];
  let interruptLevelSubscription: { remove: () => void } | null = null;
  const synthText = new Map<string, string>();
  const synthStart = new Map<string, number>();
  const chime = (sound: VoiceChime, soft = false) =>
    options
      .chime(sound, soft)
      .catch((error) =>
        devLog(`[voice] ${sound} chime failed (${errorCode(error)}): ${String(error)}`),
      );

  const duck = (level: number) => {
    if (ramp !== null) clearInterval(ramp);
    const from = volume;
    let step = 0;
    const next = () => {
      step += 1;
      volume = from + ((level - from) * step) / DUCK_STEPS;
      engine.duck(volume);
      if (step === DUCK_STEPS && ramp !== null) {
        clearInterval(ramp);
        ramp = null;
      }
    };
    next();
    ramp = setInterval(next, DUCK_STEP_MS);
  };

  const dispatch = (event: VoiceSpeechEvent) => {
    if (disposed) return;
    if (event.type !== "tick") lastStep = { name: event.type, atMs: now() };
    apply(stepVoiceSpeech(state, event, inputs.config));
  };

  const apply = (step: { state: VoiceSpeechState; effects: ReadonlyArray<VoiceSpeechEffect> }) => {
    if (step.state !== state) {
      state = step.state;
      options.onChange(state, inputs.config);
    }
    if (state.interrupt !== null && interruptLevelSubscription === null) {
      interruptLevels = [];
      interruptLevelSubscription = engine.addListener("micLevel", (event) =>
        interruptLevels.push(event),
      );
    } else if (state.interrupt === null && interruptLevelSubscription !== null) {
      interruptLevelSubscription.remove();
      interruptLevelSubscription = null;
    }
    if (needsTicks(state) && ticker === null) {
      ticker = setInterval(() => dispatch({ type: "tick", atMs: now() }), TICK_MS);
    } else if (!needsTicks(state) && ticker !== null) {
      clearInterval(ticker);
      ticker = null;
    }
    for (const effect of step.effects) run(effect);
  };

  const run = (effect: VoiceSpeechEffect) => {
    if (effect.type !== "log") lastStep = { name: effect.type, atMs: now() };
    switch (effect.type) {
      case "checkModels":
        void engine
          .configure(inputs.engineConfig)
          .then(() => engine.modelStatus())
          .then(
            (status) => dispatch({ type: "modelStatus", ready: status.state === "ready" }),
            (error) => dispatch({ type: "startFailed", code: errorCode(error) }),
          );
        return;
      case "download":
        engine.downloadModels().then(
          () => dispatch({ type: "models", state: "ready", part: null, fraction: 1 }),
          (error) => {
            // A remounted session finds the first download still running; its events keep coming.
            if (errorCode(error) !== "busy") {
              dispatch({ type: "models", state: "failed", part: null, fraction: 0 });
            }
          },
        );
        return;
      case "start":
        stopping
          .then(() => engine.stop())
          .then(() => {
            if (disposed) return;
            const { vad } = inputs.engineConfig;
            devLog(
              `[voice] tuning: threshold ${vad.threshold}, min speech ${vad.minSpeechMs}ms, ` +
                `silence before scoring ${vad.minSilenceMs}ms, wait when not done ${inputs.config.unfinishedWaitMs}ms, ` +
                `send at score ${inputs.config.sendScore}`,
            );
            return engine.start();
          })
          .then(
            () => {
              if (disposed) return;
              engine.setSpeaker(inputs.speaker);
              return chime("start").then(() => {
                if (disposed) return;
                engine
                  .setVocabulary(options.vocabulary)
                  .catch((error) => devLog(`[voice] word list failed: ${errorCode(error)}`));
                dispatch({ type: "started" });
              });
            },
            (error) => dispatch({ type: "startFailed", code: errorCode(error) }),
          );
        return;
      case "setMuted":
        engine.setMuted(effect.muted);
        return;
      case "scoreTurn":
        engine.turnScore(effect.fromMs, effect.toMs).then(
          (result) =>
            dispatch({
              type: "scored",
              toMs: effect.toMs,
              probability: result.probability,
              atMs: now(),
            }),
          (error) => devLog(`[voice] turn score failed: ${errorCode(error)}`),
        );
        return;
      case "transcribe": {
        const heard = (text: string) =>
          dispatch({
            type: "transcribed",
            fromMs: effect.fromMs,
            text,
            messageId: options.newMessageId(),
            atMs: now(),
          });
        engine.transcribe(effect.fromMs, effect.toMs).then(
          (result) => {
            for (const swap of result.replaced ?? []) {
              devLog(`[voice] word list: "${swap.from}" -> "${swap.to}"`);
            }
            heard(result.text);
          },
          (error) => {
            devLog(`[voice] transcribe failed: ${errorCode(error)}`);
            heard("");
          },
        );
        return;
      }
      case "probe": {
        const probed = (text: string) =>
          dispatch({
            type: "probed",
            speechMs: effect.speechMs,
            toMs: effect.toMs,
            text,
            atMs: now(),
          });
        engine.transcribe(effect.fromMs, effect.toMs).then(
          (result) => probed(result.text),
          (error) => {
            devLog(`[voice] interrupt check failed: ${errorCode(error)}`);
            probed("");
          },
        );
        return;
      }
      case "askGate": {
        const levels = interruptLevels
          .filter((sample) => sample.atMs >= effect.fromMs)
          .map((sample) => sample.level);
        const micLevel = levels.length === 0 ? null : levelStats(levels);
        const speakingPeak = speakingPeaks.length === 0 ? null : median(speakingPeaks);
        devLog(
          `[voice] gate ask ${effect.id}: "${effect.heard}" over "${effect.agentSaid}", mic ${
            micLevel === null
              ? "unknown"
              : `median ${micLevel.median.toFixed(3)}, peak ${micLevel.peak.toFixed(3)} over ${levels.length} windows`
          }, his usual peak ${speakingPeak?.toFixed(3) ?? "unknown"}${effect.endsCall ? ", over the goodbye" : ""}`,
        );
        const gated = (verdict: "stop" | "go" | null, detail: string) =>
          dispatch({ type: "gated", id: effect.id, verdict, detail, atMs: now() });
        inputs
          .askGate({
            heard: effect.heard,
            agentSaid: effect.agentSaid,
            endsCall: effect.endsCall,
            micLevel,
            speakingPeak,
          })
          .then(
            (answer) => gated(answer.verdict, `model ${Math.round(answer.modelMs)}ms`),
            (error) => gated(null, errorText(error)),
          );
        return;
      }
      case "send": {
        const { messageId } = effect;
        const startedAt = now();
        inputs.send(effect.text, messageId).then(
          () => dispatch({ type: "sent", ok: true, messageId, atMs: now() }),
          () => dispatch({ type: "sent", ok: false, messageId, atMs: now() }),
        );
        devLog(`[voice] send ran ${Math.round(now() - startedAt)}ms before returning`);
        return;
      }
      case "holdSends":
        inputs
          .holdSends(effect.held)
          .catch((error) =>
            devLog(
              `[voice] could not ${effect.held ? "hold" : "release"} sends: ${errorText(error)}`,
            ),
          );
        return;
      case "stopRun":
        inputs.stopRun(effect.runId, effect.queued).then(
          () => {
            devLog(`[voice] run ${effect.runId} stop accepted`);
            dispatch({ type: "stopAnswered", runId: effect.runId, accepted: true, atMs: now() });
          },
          (error) => {
            devLog(`[voice] run ${effect.runId} stop refused: ${errorText(error)}`);
            dispatch({ type: "stopAnswered", runId: effect.runId, accepted: false, atMs: now() });
          },
        );
        return;
      case "news":
        inputs
          .news(effect.text)
          .catch((error) => devLog(`[voice] could not queue Home's news: ${String(error)}`));
        return;
      case "speak":
        devLog(`[voice] speak ${effect.id}`);
        if (inputs.engineConfig.logStages) synthText.set(effect.id, effect.text);
        engine
          .speak({ id: effect.id, text: effect.text })
          .catch((error) =>
            dispatch({ type: "speakFailed", id: effect.id, code: errorCode(error), atMs: now() }),
          );
        return;
      case "stopSpeech":
        engine.stopSpeech(effect.fadeMs);
        return;
      case "duck":
        duck(effect.level);
        return;
      case "chime":
        void chime(effect.sound, effect.soft);
        return;
      case "ready":
        wentLive = true;
        options.onReady();
        return;
      case "hangUp":
        options.onHangUp();
        return;
      case "log":
        devLog(effect.line);
        return;
    }
  };

  const subscriptions = [
    engine.addListener("vad", (event) => {
      if (speechLevels !== null && speechLevels.length > 0) {
        devLog(
          `[voice] mic while speaking: ${levelSummary(speechLevels)}, on ${state.output ?? "unknown"}`,
        );
        const peak = Math.max(...speechLevels);
        dispatch({ type: "segment", fromMs: segmentFromMs, peak, verdict: noiseFloor.judge(peak) });
        if (!segmentOverAgent) {
          speakingPeaks.push(peak);
          if (speakingPeaks.length > SPEAKING_PEAKS_KEPT) speakingPeaks.shift();
        }
      }
      speechLevelSubscription?.remove();
      speechLevelSubscription = null;
      voiceOn = event.speaking;
      if (event.speaking) {
        segmentFromMs = event.atMs;
        segmentOverAgent = isSpeaking(state.queue);
      }
      speechLevels = event.speaking ? [] : null;
      if (event.speaking && !inputs.engineConfig.logStages) {
        speechLevelSubscription = engine.addListener("micLevel", (level) =>
          speechLevels?.push(level.level),
        );
      }
      dispatch({ type: "vad", speaking: event.speaking, speechMs: event.atMs, atMs: now() });
    }),
    // Dev only: with a listener, every level window crosses to JS, even with the call minimized.
    ...(inputs.engineConfig.logStages
      ? [
          engine.addListener("micLevel", (event) => {
            speechLevels?.push(event.level);
            hearRoom(event.level);
          }),
        ]
      : []),
    engine.addListener("playback", (event) =>
      dispatch({ type: "playback", id: event.id, state: event.state, atMs: now() }),
    ),
    engine.addListener("models", (event) =>
      dispatch({ type: "models", state: event.state, part: event.part, fraction: event.fraction }),
    ),
    engine.addListener("route", (event) => {
      noiseFloor.reset();
      dispatch({ type: "route", output: event.output });
    }),
    engine.addListener("interruption", (event) =>
      dispatch({ type: "interruption", phase: event.phase }),
    ),
    engine.addListener("stage", (event) => {
      devLog(`[voice] stage ${event.name}`);
      const line = synthLine(event);
      if (line !== null) devLog(line);
    }),
    engine.addListener("error", (event) =>
      dispatch({ type: "error", code: event.code, message: event.message }),
    ),
  ];

  function hearRoom(level: number) {
    const at = now();
    if (isSpeaking(state.queue)) {
      agentSoundAt = at;
      return;
    }
    const amarTalking = voiceOn || isTurnOpen(state.turn) || state.interrupt !== null;
    if (amarTalking || level === 0 || at - agentSoundAt < ECHO_TAIL_MS) return;
    noiseFloor.hear(level);
    if (at - floorLoggedAt < FLOOR_LOG_MS) return;
    const floor = noiseFloor.level();
    if (floor === null) return;
    floorLoggedAt = at;
    devLog(`[voice] noise floor ${floor.toFixed(4)}`);
  }

  function synthLine(stage: { readonly name: string; readonly atMs: number }): string | null {
    const [name, rest] = splitStage(stage.name);
    const [id = "", audio] = rest.split(" ");
    if (name === "synth.start") synthStart.set(id, stage.atMs);
    if (name !== "synth.end") return null;
    const startedAt = synthStart.get(id);
    const text = synthText.get(id);
    synthStart.delete(id);
    synthText.delete(id);
    if (startedAt === undefined || text === undefined) return null;
    const ms = Math.round(stage.atMs - startedAt);
    const audioMs = Number.parseInt(audio ?? "", 10);
    const perSecond =
      audioMs > 0
        ? `, ${(audioMs / 1000).toFixed(1)}s audio, ${Math.round((ms * 1000) / audioMs)}ms/s`
        : "";
    return `[voice] synth ${ms}ms, ${text.length} chars${perSecond}, paradee`;
  }

  let due = now() + STALL_CHECK_MS;
  const watchdog = inputs.engineConfig.logStages
    ? setInterval(() => {
        const at = now();
        const late = at - due;
        if (late > STALL_LOG_MS) {
          const after = Math.max(0, Math.round(due - lastStep.atMs));
          devLog(`[voice] js blocked ${Math.round(late)}ms, ${after}ms after ${lastStep.name}`);
        }
        due = at + STALL_CHECK_MS;
      }, STALL_CHECK_MS)
    : null;

  const opened = openVoiceSpeech(options.previous);
  state = opened.state;
  options.onChange(state, inputs.config);
  apply(opened);

  return {
    dispatch,
    update(next) {
      const reconfigure = JSON.stringify(next.engineConfig) !== JSON.stringify(inputs.engineConfig);
      const reroute = next.speaker !== inputs.speaker;
      inputs = next;
      if (reroute && !disposed) engine.setSpeaker(next.speaker);
      if (reconfigure && !disposed) {
        engine.configure(next.engineConfig).catch((error) => {
          dispatch({ type: "error", code: errorCode(error), message: String(error) });
        });
      }
    },
    dispose() {
      disposed = true;
      if (ticker !== null) clearInterval(ticker);
      if (ramp !== null) clearInterval(ramp);
      if (watchdog !== null) clearInterval(watchdog);
      interruptLevelSubscription?.remove();
      speechLevelSubscription?.remove();
      for (const subscription of subscriptions) subscription.remove();
      engine.stopSpeech(0);
      // The end chime plays on the call's own route, so it goes before the engine stops.
      const stop = () => engine.stop().catch(() => {});
      stopping = wentLive ? chime("end").then(stop) : stop();
    },
  };
}

function levelSummary(levels: ReadonlyArray<number>): string {
  const sorted = [...levels].sort((left, right) => left - right);
  const at = (quantile: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(quantile * sorted.length))]!.toFixed(3);
  return `median ${at(0.5)}, p90 ${at(0.9)}, peak ${at(1)} over ${sorted.length} windows`;
}

function levelStats(levels: ReadonlyArray<number>): VoiceGateMicLevel {
  return { median: median(levels), peak: Math.max(...levels) };
}

function median(values: ReadonlyArray<number>): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function splitStage(name: string): readonly [string, string] {
  const colon = name.indexOf(":");
  return colon === -1 ? [name, ""] : [name.slice(0, colon), name.slice(colon + 1)];
}

/** Stamps a dev log line with the time since this session's engine opened. */
function sinceOpen(ms: number): string {
  return `+${(ms / 1000).toFixed(3)}s`;
}

function errorText(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message);
  }
  return String(error);
}

function errorCode(error: unknown): string {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : "unknown";
}
