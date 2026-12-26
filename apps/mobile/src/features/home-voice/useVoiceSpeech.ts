import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";

import { voiceEngine, type VoiceEngine } from "../../../modules/t3-voice-mode";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentThread } from "../../state/threads";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { loadVoiceChimes, playVoiceChime } from "./voiceChime";
import { openCallLog, recordCall, voiceLog } from "./voiceDiagnostics";
import {
  askVoiceGate,
  endVoiceSession,
  holdVoiceSends,
  sendPeerNews,
  sendVoiceMessage,
  stopVoiceRun,
  updateVoiceSession,
  voiceGateAtom,
  voiceSessionAtom,
  type VoiceSession,
} from "./voiceSession";
import { recordPlayback, type PlaybackRecorder } from "./voicePlayback";
import {
  homeModelSelectionAtom,
  voiceGateInstanceAtom,
  voiceIdAtom,
  voiceModeSettingsAtom,
} from "./voiceSettings";
import {
  createVoiceSpeechDriver,
  type VoiceSpeechDriver,
  type VoiceSpeechPorts,
} from "./voiceSpeechDriver";
import { threadEvent } from "./voiceThreadEvent";
import { VOICE_VOCABULARY } from "./voiceVocabulary";
import type { VoiceSpeechState } from "./voiceSpeechTypes";

export type VoiceSpeechView = Pick<VoiceSpeechState, "engine" | "own" | "playback">;

export const voiceSpeechAtom = Atom.make<VoiceSpeechView | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("home-voice:speech"),
);

const NO_THREAD = { messages: [], runs: [], turnItems: [] };

let driver: VoiceSpeechDriver | null = null;

export function retryVoiceEngine() {
  driver?.dispatch({ type: "retry" });
}

export function setCallAudio(active: boolean) {
  driver?.dispatch({ type: "callAudio", active });
}

export function voiceNews(text: string) {
  driver?.dispatch({ type: "news", text });
}

export function useVoiceThread({ thread, threadCreated }: VoiceSession) {
  const { data } = useEnvironmentThread(
    threadCreated ? thread.environmentId : null,
    threadCreated ? thread.threadId : null,
  );
  return Option.getOrNull(data);
}

export function useVoiceOffline({ environmentId }: ScopedThreadRef): boolean {
  const runtime = useRemoteEnvironmentRuntime(environmentId);
  return runtime !== null && runtime.connectionState !== "connected";
}

export function useVoiceSpeech(session: VoiceSession, homeWorking: boolean) {
  const { thread, peer, call, muted, speaker } = session;
  const { environmentId, threadId } = thread;
  const voiceId = useAtomValue(voiceIdAtom);
  const { messages, runs, turnItems } = useVoiceThread(session) ?? NO_THREAD;
  const online = !useVoiceOffline(thread);
  const gateInstance = useAtomValue(voiceGateInstanceAtom(environmentId));
  const gate = useAtomValue(
    voiceGateAtom({
      environmentId,
      input: {
        callId: threadId,
        peer: peer.threadId,
        ...(gateInstance === undefined ? {} : { instanceId: gateInstance }),
      },
    }),
  );
  const gateReady = AsyncResult.isSuccess(gate) && gate.value.ready;

  const [start] = useState(() => ({
    audio: { voiceId, speaker },
    agentCall: call,
    heard: threadEvent({ messages, runs, turnItems }).replies.map((reply) => reply.id),
  }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native engine runs for as long as the call
  useEffect(() => {
    if (voiceEngine === null) return;
    const closeLog = openCallLog(thread);
    loadVoiceChimes();
    const recorder = recordPlayback(thread);
    const opened = createVoiceSpeechDriver({
      ...start,
      engine: voiceEngine,
      vocabulary: VOICE_VOCABULARY,
      ports: voicePorts(voiceEngine, thread, recorder),
    });
    driver = opened;
    return () => {
      driver = null;
      appAtomRegistry.set(voiceSpeechAtom, null);
      recorder.flush();
      void opened.dispose().then(closeLog);
    };
  }, [thread, start]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native voice and its route
  useEffect(() => driver?.setAudio({ voiceId, speaker }), [voiceId, speaker]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the gate lives on the server for as long as the call
  useEffect(() => driver?.dispatch({ type: "gate", ready: gateReady }), [gateReady]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mute silences the native mic
  useEffect(() => driver?.dispatch({ type: "muted", muted }), [muted]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a lost server is told through the native voice
  useEffect(() => driver?.dispatch({ type: "connection", online, atMs: Date.now() }), [online]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Home's work sets the native waiting sound
  useEffect(() => driver?.dispatch({ type: "home", working: homeWorking }), [homeWorking]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- streamed replies go out through the native voice
  useEffect(
    () => driver?.dispatch(threadEvent({ messages, runs, turnItems })),
    [messages, runs, turnItems],
  );
}

function voicePorts(
  engine: VoiceEngine,
  thread: ScopedThreadRef,
  recorder: PlaybackRecorder,
): VoiceSpeechPorts {
  return {
    send: async (text, messageId) => {
      const settings = appAtomRegistry.get(voiceModeSettingsAtom);
      if (settings === null) throw new Error("No voice project");
      const home = appAtomRegistry.get(homeModelSelectionAtom(thread.environmentId));
      await sendVoiceMessage(settings, home, thread, text, messageId);
    },
    news: (text) => sendPeerNews(thread, text),
    askGate: (question) => askVoiceGate(thread, question),
    holdSends: (held) => holdVoiceSends(thread, held),
    stopRun: (runId, queued) => stopVoiceRun(thread, runId, queued),
    chime: (sound, late) => playVoiceChime(engine, sound, late),
    record: async () => {
      // A later start of the same call would overwrite its recording.
      if (appAtomRegistry.get(voiceSessionAtom)?.liveAtMs === null) await recordCall(engine);
    },
    newMessageId: uuidv4,
    log: voiceLog,
    onReady: () => {
      updateVoiceSession(({ liveAtMs }) => ({ liveAtMs: liveAtMs ?? Date.now() }));
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    },
    onSpeaker: (on) => updateVoiceSession(() => ({ speaker: on })),
    onHangUp: endVoiceSession,
    onChange: ({ engine: status, own, playback }) => {
      recorder.update(playback);
      const shown = appAtomRegistry.get(voiceSpeechAtom);
      if (shown?.engine === status && shown.own === own && shown.playback === playback) return;
      appAtomRegistry.set(voiceSpeechAtom, { engine: status, own, playback });
    },
  };
}
