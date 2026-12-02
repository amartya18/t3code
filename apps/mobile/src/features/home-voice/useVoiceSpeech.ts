import { useAtomValue } from "@effect/atom-react";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { useEffect, useRef } from "react";

import { voiceEngine } from "../../../modules/t3-voice-mode";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { useQuietThreadShell } from "../../state/entities";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { callPhase, type CallPhase } from "./callPhase";
import { useVoiceThread } from "./useVoiceCall";
import { recordCallOnPhone } from "./phoneCallRecording";
import { playVoiceChime } from "./voiceChime";
import { DEFAULT_VOICE_TUNING, voiceEngineConfig, voiceSpeechConfig } from "./voiceEngine";
import { askVoiceGate, holdVoiceSends, voiceGateAtom } from "./voiceGate";
import { voiceDevLog } from "./voiceLogUpload";
import {
  endVoiceSession,
  markVoiceLive,
  sendHomeNews,
  sendVoiceMessage,
  stopVoiceRun,
  type VoiceSession,
} from "./voiceSession";
import { useVoiceModeSettings, voiceModeSettingsAtom } from "./voiceSettings";
import { threadEvent } from "./voiceThreadEvent";
import {
  type OwnLine,
  type ReplyShown,
  type VoiceCue,
  type VoiceEngineStatus,
  type VoiceSpeechState,
} from "./voiceSpeech";
import {
  createVoiceSpeechDriver,
  type VoiceSpeechDriver,
  type VoiceSpeechInputs,
} from "./voiceSpeechDriver";
import type { TranscriptSpeech } from "./voiceTranscript";
import { VOICE_VOCABULARY } from "./voiceVocabulary";

/** What the call screen draws of the speech session. */
export interface VoiceSpeechView {
  readonly engine: VoiceEngineStatus;
  readonly phase: CallPhase;
  readonly own: OwnLine | null;
  readonly shown: ReadonlyMap<string, ReplyShown>;
}

export const voiceSpeechAtom = Atom.make<VoiceSpeechView | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("home-voice:speech"),
);

/** Who has the call's floor; null without on-device speech. */
export const voicePhaseAtom = Atom.make(
  (get): CallPhase | null => get(voiceSpeechAtom)?.phase ?? null,
).pipe(Atom.withLabel("home-voice:phase"));

/** The id of Amar's latest line sent by voice; changes once per sent line. */
export const voiceSentAtom = Atom.make(
  (get): string | null =>
    get(voiceSpeechAtom)?.own?.messageId ?? Option.getOrNull(get.self<string | null>()),
).pipe(Atom.withLabel("home-voice:sent"));

/** What the transcript draws of the session; changes once a line or a chunk, not every word. */
export const voiceTranscriptSpeechAtom = Atom.make((get): TranscriptSpeech | null => {
  const view = get(voiceSpeechAtom);
  if (view === null) return null;
  const previous = Option.getOrNull(get.self<TranscriptSpeech | null>());
  return previous?.own === view.own && previous.shown === view.shown
    ? previous
    : { own: view.own, shown: view.shown };
}).pipe(Atom.withLabel("home-voice:transcript-speech"));

let live: VoiceSpeechDriver | null = null;
/** Outlives a remount of the runner, so a restarted engine never repeats a reply. */
let remembered: { readonly key: string; readonly state: VoiceSpeechState } | null = null;

export function retryVoiceEngine() {
  live?.dispatch({ type: "retry" });
}

export function voiceCue(sound: VoiceCue) {
  live?.dispatch({ type: "cue", sound });
}

/** Hands Home's news to the speech session, which picks when the agent gets it; without one it goes now. */
export function voiceNews(thread: ScopedThreadRef, text: string) {
  if (live === null) void sendHomeNews(thread, text);
  else live.dispatch({ type: "news", text });
}

/** Runs on-device speech for the session's whole life, whether its call screen is open or not. */
export function useVoiceSpeech(session: VoiceSession) {
  const { thread, muted, speaker } = session;
  const settings = useVoiceModeSettings();
  const threadState = useVoiceThread(session);
  const runtime = useRemoteEnvironmentRuntime(thread.environmentId);
  const online = runtime === null || runtime.connectionState === "connected";
  const working = threadRuntimeIsActive(useQuietThreadShell(thread)?.runtime);
  const projection = Option.getOrNull(threadState.data);
  const messages = projection?.messages;
  const runs = projection?.runs;
  const turnItems = projection?.turnItems;
  const gate = useAtomValue(
    voiceGateAtom({ environmentId: thread.environmentId, input: { callId: thread.threadId } }),
  );
  const gateReady = AsyncResult.isSuccess(gate) && gate.value.ready;
  const tuning = settings?.tuning ?? DEFAULT_VOICE_TUNING;
  const inputs: VoiceSpeechInputs = {
    engineConfig: voiceEngineConfig(settings?.voiceId ?? "af_heart", tuning),
    config: voiceSpeechConfig(tuning),
    speaker,
    send: (text, messageId) =>
      settings === null
        ? Promise.reject(new Error("No voice project"))
        : sendVoiceMessage(thread, settings, text, messageId),
    askGate: (question) => askVoiceGate(thread, question),
    holdSends: (held) => holdVoiceSends(thread, held),
    news: (text) => sendHomeNews(thread, text),
    stopRun: (runId, queued) => stopVoiceRun(thread, runId, queued),
  };
  const latest = useRef(inputs);
  const { environmentId, threadId } = thread;
  const key = `${environmentId}:${threadId}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native engine reads its tuning from the session's settings
  useEffect(() => {
    latest.current = inputs;
    live?.update(inputs);
  }, [inputs]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native engine runs for as long as the session does
  useEffect(() => {
    if (voiceEngine === null) return;
    const engine =
      __DEV__ && appAtomRegistry.get(voiceModeSettingsAtom)?.recordCalls === true
        ? recordCallOnPhone(voiceEngine, { environmentId, threadId })
        : voiceEngine;
    const driver = createVoiceSpeechDriver({
      engine,
      inputs: latest.current,
      previous: remembered?.key === key ? remembered.state : null,
      vocabulary: VOICE_VOCABULARY,
      now: Date.now,
      newMessageId: uuidv4,
      log: voiceDevLog,
      chime: (sound, soft) => playVoiceChime(engine, sound, soft),
      onReady: () => {
        markVoiceLive(Date.now());
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      },
      onHangUp: endVoiceSession,
      onChange: (state) => {
        remembered = { key, state };
        publish(state);
      },
    });
    live = driver;
    return () => {
      driver.dispose();
      if (live === driver) live = null;
      appAtomRegistry.set(voiceSpeechAtom, null);
    };
  }, [key, environmentId, threadId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the gate lives on the server for as long as the call
  useEffect(() => {
    live?.dispatch({ type: "gate", ready: gateReady });
  }, [gateReady]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mute silences the native mic
  useEffect(() => {
    live?.dispatch({ type: "muted", muted, atMs: Date.now() });
  }, [muted]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a lost server is told through the native voice
  useEffect(() => {
    live?.dispatch({ type: "connection", online, atMs: Date.now() });
  }, [online]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Home's news waits on the agent's server turn
  useEffect(() => {
    live?.dispatch({ type: "working", working });
  }, [working]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- streamed replies go out through the native voice
  useEffect(() => {
    live?.dispatch(
      threadEvent(
        { messages: messages ?? [], runs: runs ?? [], turnItems: turnItems ?? [] },
        Date.now(),
      ),
    );
  }, [messages, runs, turnItems]);
}

function publish(state: VoiceSpeechState) {
  const next: VoiceSpeechView = {
    engine: state.engine,
    phase: callPhase(state),
    own: state.own,
    shown: state.shown,
  };
  const shown = appAtomRegistry.get(voiceSpeechAtom);
  if (shown !== null && sameView(shown, next)) return;
  if (process.env.EXPO_PUBLIC_VOICE_DEMO === "1" && shown?.phase !== next.phase) {
    console.log(`[voice-demo] phase ${next.phase} at ${new Date().toISOString()}`);
  }
  appAtomRegistry.set(voiceSpeechAtom, next);
}

function sameView(left: VoiceSpeechView, right: VoiceSpeechView): boolean {
  return (
    left.engine === right.engine &&
    left.phase === right.phase &&
    left.own === right.own &&
    left.shown === right.shown
  );
}
