import type { VoiceGateAskInput, VoiceGateAnswer } from "@t3tools/contracts/voiceGate";

import type { VoiceEngine, VoiceVocabularyTerm } from "../../../modules/t3-voice-mode";
import { isTurnOpen, PRE_ROLL_MS } from "./endOfTurn";
import { createNoiseFloor, median, MIC_WINDOW_MS } from "./noiseFloor";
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
const MIC_HISTORY_WINDOWS = Math.ceil(1_000 / MIC_WINDOW_MS);
const USUAL_PEAKS_KEPT = 10;
const STOP_RETRY_MS = 500;
const MAX_STOP_ASKS = 8;
const CHIME_ECHO_MS = 300;
const CHIME_MAX_MS = 2_000;

let stopping: Promise<unknown> = Promise.resolve();

type SpeakEffect = Extract<VoiceSpeechEffect, { type: "speak" }>;

export interface VoiceSpeechPorts {
  readonly send: (text: string, messageId: string) => Promise<unknown>;
  readonly news: (text: string) => Promise<unknown>;
  readonly askGate: (question: Omit<VoiceGateAskInput, "callId">) => Promise<VoiceGateAnswer>;
  readonly holdSends: (held: boolean) => Promise<unknown>;
  readonly stopRun: (runId: string, queued: boolean) => Promise<unknown>;
  readonly chime: (sound: VoiceChime, late: () => boolean) => Promise<void>;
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
  let segmentInChime = false;
  let chimes: Promise<void> = Promise.resolve();
  let chimesQueued = 0;
  let chimeEchoWindow = { fromMs: Number.NEGATIVE_INFINITY, toMs: Number.NEGATIVE_INFINITY };
  let heldSpeech: Array<SpeakEffect> = [];
  const mic = followMic(
    () => state,
    () => chimesQueued > 0,
  );

  const log = (what: string) => (error: unknown) => ports.log(`${what} failed: ${String(error)}`);
  const duck = duckInSteps((level) => engine.duck(level));
  const configure = () => engine.configure(engineConfig(audio.voiceId, agentCall !== null));

  const speak = (item: SpeakEffect) =>
    engine.speak(item).catch((error) => {
      log("speak")(error);
      dispatch({ type: "playback", id: item.id, state: "stopped" });
    });

  const chime = (sound: VoiceChime) => {
    chimesQueued += 1;
    chimes = chimes.then(async () => {
      const fromMs = Date.now();
      chimeEchoWindow = { fromMs, toMs: fromMs + CHIME_MAX_MS + CHIME_ECHO_MS };
      let late = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tooLate = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          late = true;
          reject(new Error(`no end after ${CHIME_MAX_MS} ms`));
        }, CHIME_MAX_MS);
      });
      await Promise.race([ports.chime(sound, () => late), tooLate])
        .catch(log(`${sound} chime`))
        .finally(() => clearTimeout(timer));
      chimeEchoWindow = { fromMs, toMs: Date.now() + CHIME_ECHO_MS };
      chimesQueued -= 1;
      if (chimesQueued === 0) heldSpeech.splice(0).forEach(speak);
    });
    return chimes;
  };

  const inChimeEcho = (holdMs: number) => {
    const speechMs = Date.now() - holdMs;
    return speechMs >= chimeEchoWindow.fromMs && speechMs <= chimeEchoWindow.toMs;
  };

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
        mic.resetSegment();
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
        if (chimesQueued > 0) heldSpeech.push(effect);
        else void speak(effect);
        return;
      case "stopSpeech":
        heldSpeech = [];
        return engine.stopSpeech(effect.fadeMs);
      case "chime":
        void chime(effect.sound);
        return;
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
    engine.addListener("micLevel", ({ level, atMs }) => mic.hear(level, atMs)),
    engine.addListener("vad", ({ speaking, atMs: speechMs }) => {
      const { minSpeechMs, minSilenceMs } = TURN_CONFIG.vad;
      if (speaking) {
        mic.startSegment(speechMs);
        segmentInChime = inChimeEcho(minSpeechMs);
      } else {
        const chimeEcho = segmentInChime && inChimeEcho(minSilenceMs);
        dispatch({
          type: "segment",
          fromMs: segmentFromMs,
          ...mic.endSegment(speechMs),
          chimeEcho,
        });
      }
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
      heldSpeech = [];
      // CallKit closes the audio session as a call ends, so no chime may keep the engine up past it.
      stopping = (wentLive && agentCall === null ? chime("end") : Promise.resolve())
        .then(() => engine.stop())
        .catch(log("engine stop"));
      return stopping;
    },
  };
}

function followMic(state: () => VoiceSpeechState, chiming: () => boolean) {
  const room = createNoiseFloor();
  const recent: Array<{ atMs: number; level: number; quiet: boolean }> = [];
  let peak = 0;
  let segment: "alone" | "overAgent" | null = null;
  let agentSoundAtMs = Number.NEGATIVE_INFINITY;
  let usualPeaks: ReadonlyArray<number> = [];

  function assignPendingLevels(beforeMs = Number.NEGATIVE_INFINITY) {
    while (recent.length > MIC_HISTORY_WINDOWS || (recent[0] && recent[0].atMs < beforeMs)) {
      const sample = recent.shift()!;
      if (segment !== null) peak = Math.max(peak, sample.level);
      else if (sample.quiet) room.hear(sample.level);
    }
  }

  return {
    resetRoom() {
      recent.length = 0;
      peak = 0;
      room.reset();
    },
    resetSegment() {
      recent.length = 0;
      peak = 0;
      segment = null;
    },
    hear(level: number, atMs: number) {
      if (state().mic.kind === "muted") return;
      if (isSpeaking(state()) || chiming()) agentSoundAtMs = atMs;
      const quiet = segment === null && state().interrupt === null && !isTurnOpen(state());
      const echo = atMs - agentSoundAtMs < ECHO_TAIL_MS;
      recent.push({ level, atMs, quiet: quiet && !echo && level > 0 });
      assignPendingLevels();
    },
    startSegment(atMs: number) {
      assignPendingLevels(atMs - PRE_ROLL_MS);
      peak = 0;
      segment = isSpeaking(state()) ? "overAgent" : "alone";
    },
    endSegment(atMs: number) {
      assignPendingLevels(atMs);
      const verdict = room.judge(peak);
      const roomNoise = verdict.kind === "judged" && verdict.roomNoise;
      if (segment === "alone" && !roomNoise) {
        usualPeaks = [...usualPeaks.slice(1 - USUAL_PEAKS_KEPT), peak];
      }
      segment = null;
      return { peak, verdict };
    },
    loudness() {
      const usual = median(usualPeaks);
      const current =
        segment !== null ? recent.reduce((max, sample) => Math.max(max, sample.level), peak) : peak;
      return usual > 0 ? { loudness: current / usual } : {};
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
