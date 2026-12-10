import type { VoiceGateAskInput, VoiceGateAnswer } from "@t3tools/contracts";

import type { VoiceEngine, VoiceVocabularyTerm } from "../../../modules/t3-voice-mode";
import { isTurnOpen } from "./endOfTurn";
import { createNoiseFloor, median } from "./noiseFloor";
import type { VoiceChime } from "./voiceChime";
import { engineConfig, TURN_CONFIG } from "./voiceEngine";
import type { ParadeeVoiceId } from "./voiceSettings";
import { needsTicks, openVoiceSpeech, stepVoiceSpeech } from "./voiceSpeech";
import { isSpeaking } from "./voiceSpeechReplies";
import type {
  VoiceSpeechEffect,
  VoiceSpeechEvent,
  VoiceSpeechState,
  VoiceSpeechStep,
} from "./voiceSpeechTypes";

const TICK_MS = 100;
const DUCK_STEPS = 4;
const DUCK_STEP_MS = 20;
const ECHO_TAIL_MS = 500;
const USUAL_PEAKS_KEPT = 10;
const STOP_RETRY_MS = 500;
const MAX_STOP_ASKS = 8;

let stopping: Promise<unknown> = Promise.resolve();

export interface VoiceSpeechPorts {
  readonly send: (text: string, messageId: string) => Promise<unknown>;
  readonly news: (text: string) => Promise<unknown>;
  readonly askGate: (question: Omit<VoiceGateAskInput, "callId">) => Promise<VoiceGateAnswer>;
  readonly holdSends: (held: boolean) => Promise<unknown>;
  readonly stopRun: (runId: string, queued: boolean) => Promise<unknown>;
  readonly chime: (sound: VoiceChime) => Promise<void>;
  readonly record: () => Promise<void>;
  readonly newMessageId: () => string;
  readonly log: (line: string) => void;
  readonly onReady: () => void;
  readonly onSpeaker: (on: boolean) => void;
  readonly onHangUp: () => void;
  readonly onChange: (state: VoiceSpeechState) => void;
}

export interface VoiceAudio {
  readonly voiceId: ParadeeVoiceId;
  readonly speaker: boolean;
}

export type VoiceSpeechDriver = ReturnType<typeof createVoiceSpeechDriver>;

export function createVoiceSpeechDriver(options: {
  readonly engine: VoiceEngine;
  readonly ports: VoiceSpeechPorts;
  readonly audio: VoiceAudio;
  readonly heard: ReadonlyArray<string>;
  readonly agentCall: { readonly opener: string } | null;
  readonly vocabulary: ReadonlyArray<VoiceVocabularyTerm>;
}) {
  const { engine, ports, agentCall } = options;
  let { audio } = options;
  let state: VoiceSpeechState;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let disposed = false;
  let wentLive = false;
  let segmentFromMs = 0;
  let engineSteps = 0;
  let engineBusy: Promise<void> = Promise.resolve();
  const mic = followMic(() => state);

  const log = (what: string) => (error: unknown) => ports.log(`${what} failed: ${String(error)}`);
  const chime = (sound: VoiceChime) => ports.chime(sound).catch(log(`${sound} chime`));
  const duck = duckInSteps((level) => engine.duck(level));
  const configure = () => engine.configure(engineConfig(audio.voiceId, agentCall !== null));

  const dispatch = (event: VoiceSpeechEvent) => {
    if (disposed) return;
    if (event.type !== "tick" && event.type !== "thread") ports.log(`> ${JSON.stringify(event)}`);
    apply(stepVoiceSpeech(state, event, TURN_CONFIG));
  };

  const apply = (step: VoiceSpeechStep) => {
    state = step.state;
    ports.onChange(state);
    if (!needsTicks(state)) {
      clearInterval(ticker);
      ticker = undefined;
    } else {
      ticker ??= setInterval(() => dispatch({ type: "tick", atMs: Date.now() }), TICK_MS);
    }
    for (const effect of step.effects) {
      ports.log(`< ${JSON.stringify(effect)}`);
      run(effect);
    }
  };

  /** The native engine can't start and stop at once. */
  const engineStep = (step: (stale: () => boolean) => Promise<void>) => {
    const number = ++engineSteps;
    const stale = () => disposed || number !== engineSteps;
    engineBusy = engineBusy.then(() => (stale() ? undefined : step(stale)));
  };

  const start = async (stale: () => boolean) => {
    try {
      await stopping;
      await engine.stop();
      if (stale()) return;
      await ports.record();
      if (stale()) return;
      if (agentCall !== null) engine.setSpeaker(audio.speaker);
      await engine.start();
      if (stale()) return;
      if (agentCall === null) engine.setSpeaker(audio.speaker);
      await chime("start");
      engine.setVocabulary(options.vocabulary).catch(log("word list"));
      if (!stale()) dispatch({ type: "started" });
    } catch (error) {
      if (!stale()) dispatch({ type: "startFailed", code: errorCode(error) });
    }
  };

  const transcribe = (fromMs: number, toMs: number) =>
    engine.transcribe(fromMs, toMs).then(
      (result) => result.text,
      (error) => {
        log("transcribe")(error);
        return "";
      },
    );

  const stopRun = async (runId: string, queued: boolean) => {
    for (let ask = 1; ask <= MAX_STOP_ASKS; ask++) {
      if (disposed) return;
      try {
        await ports.stopRun(runId, queued);
        return;
      } catch (error) {
        log("stop")(error);
        await after(STOP_RETRY_MS);
      }
    }
  };

  const run = (effect: VoiceSpeechEffect) => {
    switch (effect.type) {
      case "checkModels":
        configure()
          .then(() => engine.modelStatus())
          .then(
            (status) => dispatch({ type: "modelStatus", ready: status.state === "ready" }),
            (error) => dispatch({ type: "startFailed", code: errorCode(error) }),
          );
        return;
      case "download":
        engine.downloadModels().catch(log("download"));
        return;
      case "start":
        return engineStep(start);
      case "stop":
        return engineStep(() => engine.stop().catch(log("engine stop")));
      case "setMuted":
        return engine.setMuted(effect.muted);
      case "scoreTurn":
        engine
          .turnScore(effect.fromMs, effect.toMs)
          .then(
            ({ probability }) => dispatch({ type: "scored", toMs: effect.toMs, probability }),
            log("turn score"),
          );
        return;
      case "transcribe": {
        const { fromMs } = effect;
        void transcribe(fromMs, effect.toMs).then((text) =>
          dispatch({ type: "transcribed", fromMs, text, messageId: ports.newMessageId() }),
        );
        return;
      }
      case "probe": {
        const { speechMs, toMs } = effect;
        void transcribe(effect.fromMs, toMs).then((text) =>
          dispatch({ type: "probed", speechMs, toMs, text, atMs: Date.now() }),
        );
        return;
      }
      case "askGate": {
        const { id, heard, agentSaid, endsCall } = effect;
        const loudness = mic.loudness();
        ports.log(`gate ask ${JSON.stringify({ id, ...loudness })}`);
        ports.askGate({ heard, agentSaid, endsCall, ...loudness }).then(
          ({ verdict }) => dispatch({ type: "gated", id, verdict, atMs: Date.now() }),
          (error) => {
            log("gate")(error);
            dispatch({ type: "gated", id, verdict: null, atMs: Date.now() });
          },
        );
        return;
      }
      case "send": {
        const { messageId } = effect;
        ports.send(effect.text, messageId).then(
          () => dispatch({ type: "sent", ok: true, messageId }),
          () => dispatch({ type: "sent", ok: false, messageId }),
        );
        return;
      }
      case "news":
        ports.news(effect.text).catch(log("news"));
        return;
      case "holdSends":
        ports.holdSends(effect.held).catch(log("hold"));
        return;
      case "stopRun":
        void stopRun(effect.runId, effect.queued);
        return;
      case "speak":
        engine.speak(effect).catch((error) => {
          log("speak")(error);
          dispatch({ type: "playback", id: effect.id, state: "stopped" });
        });
        return;
      case "stopSpeech":
        return engine.stopSpeech(effect.fadeMs);
      case "duck":
        return duck(effect.level);
      case "ready":
        wentLive = true;
        return ports.onReady();
      case "hangUp":
        return ports.onHangUp();
    }
  };

  const subscriptions = [
    engine.addListener("micLevel", ({ level }) => mic.hear(level)),
    engine.addListener("vad", ({ speaking, atMs: speechMs }) => {
      if (speaking) mic.startSegment();
      else dispatch({ type: "segment", fromMs: segmentFromMs, ...mic.endSegment() });
      segmentFromMs = speechMs;
      dispatch({ type: "vad", speaking, speechMs, atMs: Date.now() });
    }),
    engine.addListener("playback", ({ id, state }) => dispatch({ type: "playback", id, state })),
    engine.addListener("models", ({ state, part, fraction }) =>
      dispatch({ type: "models", state, part, fraction }),
    ),
    engine.addListener("route", ({ output }) => {
      ports.log(`route ${output}`);
      mic.resetRoom();
      const speaker = output === "Speaker";
      if (agentCall === null || speaker === audio.speaker) return;
      audio = { ...audio, speaker };
      ports.onSpeaker(speaker);
    }),
    engine.addListener("interruption", ({ phase }) => dispatch({ type: "interruption", phase })),
    engine.addListener("error", ({ code, message }) => dispatch({ type: "error", code, message })),
  ];
  apply(openVoiceSpeech(options.heard, agentCall?.opener));

  return {
    dispatch,
    setAudio(next: VoiceAudio) {
      const before = audio;
      audio = next;
      if (next.speaker !== before.speaker) engine.setSpeaker(next.speaker);
      if (next.voiceId !== before.voiceId) configure().catch(log("configure"));
    },
    dispose(): Promise<unknown> {
      disposed = true;
      clearInterval(ticker);
      for (const subscription of subscriptions) subscription.remove();
      engine.stopSpeech(0);
      // CallKit closes the audio session as a call ends, so no chime may keep the engine up past it.
      stopping = (wentLive && agentCall === null ? chime("end") : Promise.resolve())
        .then(() => engine.stop())
        .catch(log("engine stop"));
      return stopping;
    },
  };
}

function followMic(state: () => VoiceSpeechState) {
  const room = createNoiseFloor();
  let segment: { peak: number; readonly overAgent: boolean } = { peak: 0, overAgent: false };
  let voiceOn = false;
  let agentSoundAtMs = Number.NEGATIVE_INFINITY;
  let usualPeaks: ReadonlyArray<number> = [];
  return {
    resetRoom: room.reset,
    hear(level: number) {
      if (voiceOn) segment.peak = Math.max(segment.peak, level);
      if (isSpeaking(state())) agentSoundAtMs = Date.now();
      const quiet = !voiceOn && state().interrupt === null && !isTurnOpen(state());
      const echo = Date.now() - agentSoundAtMs < ECHO_TAIL_MS;
      if (quiet && !echo && level > 0) room.hear(level);
    },
    startSegment() {
      voiceOn = true;
      segment = { peak: 0, overAgent: isSpeaking(state()) };
    },
    endSegment() {
      voiceOn = false;
      const verdict = room.judge(segment.peak);
      const roomNoise = verdict.kind === "judged" && verdict.roomNoise;
      if (!segment.overAgent && !roomNoise) {
        usualPeaks = [...usualPeaks.slice(1 - USUAL_PEAKS_KEPT), segment.peak];
      }
      return { peak: segment.peak, verdict };
    },
    loudness() {
      const usual = median(usualPeaks);
      return usual > 0 ? { loudness: segment.peak / usual } : {};
    },
  };
}

/** A jump in volume clicks. */
function duckInSteps(setVolume: (level: number) => void) {
  let volume = 1;
  let ramp: ReturnType<typeof setInterval> | undefined;
  return (level: number) => {
    clearInterval(ramp);
    const step = (level - volume) / DUCK_STEPS;
    let left = DUCK_STEPS;
    const next = () => {
      left -= 1;
      volume = left === 0 ? level : volume + step;
      setVolume(volume);
      if (left === 0) clearInterval(ramp);
    };
    ramp = setInterval(next, DUCK_STEP_MS);
    next();
  };
}

function after(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorCode(error: unknown): string {
  return error instanceof Error && "code" in error ? String(error.code) : "unknown";
}
