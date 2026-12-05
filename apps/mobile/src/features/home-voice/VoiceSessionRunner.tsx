import { useAtomValue } from "@effect/atom-react";
import { DEFAULT_VOICE_GATE_MODEL, type ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useEffect } from "react";

import { useThreadShell, useThreadShells } from "../../state/entities";
import { useEnvironmentThread } from "../../state/threads";
import { goodbyeReply } from "./endCall";
import { startVoiceDiagnostics } from "./voiceDiagnostics";
import { readHomeView } from "./homeView";
import { useVoiceConnection, useVoiceThread } from "./useVoiceCall";
import { useVoiceSpeech, voiceNews } from "./useVoiceSpeech";
import { VoiceRenderProfiler } from "./voiceRenderProfiler";
import { isVoiceEngineAvailable } from "./voiceEngine";
import { voiceGateAtom } from "./voiceGate";
import { useVoiceModeSettings } from "./voiceSettings";
import { voiceReplies } from "./voiceThreadEvent";
import {
  endVoiceSession,
  ensureVoiceTag,
  takeHomeUpdates,
  voiceSessionAtom,
  type VoiceSession,
} from "./voiceSession";

export function VoiceSessionRunner() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- diagnostics follow the session atom and app state for the app's life
  useEffect(startVoiceDiagnostics, []);
  const session = useAtomValue(voiceSessionAtom);
  if (session === null) return null;
  const key = `${session.thread.environmentId}:${session.thread.threadId}`;
  return (
    <VoiceRenderProfiler id="voice-session">
      <LiveVoiceSession key={key} session={session} />
      {isVoiceEngineAvailable() ? (
        <SpokenVoiceSession key={`speech:${key}`} session={session} />
      ) : (
        <TypedVoiceSession session={session} />
      )}
    </VoiceRenderProfiler>
  );
}

function SpokenVoiceSession(props: { readonly session: VoiceSession }) {
  useVoiceSpeech(props.session);
  return null;
}

function TypedVoiceSession(props: { readonly session: VoiceSession }) {
  const state = useVoiceThread(props.session);
  const { queued } = useVoiceConnection(props.session.thread);
  const messages = Option.getOrNull(Option.map(state.data, (data) => data.messages));
  const goodbye = queued.length === 0 && goodbyeReply(voiceReplies(messages ?? [])) !== null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the session lives in an atom outside React
  useEffect(() => {
    if (goodbye) endVoiceSession();
  }, [goodbye]);

  return props.session.call === null ? null : <OpenVoiceGate thread={props.session.thread} />;
}

/** The server ends an answered call when no voice session holds its gate open. */
function OpenVoiceGate(props: { readonly thread: ScopedThreadRef }) {
  const model = useVoiceModeSettings()?.gateModel ?? DEFAULT_VOICE_GATE_MODEL;
  useAtomValue(
    voiceGateAtom({
      environmentId: props.thread.environmentId,
      input: { callId: props.thread.threadId, model },
    }),
  );
  return null;
}

function LiveVoiceSession(props: { readonly session: VoiceSession }) {
  const { thread, home, threadCreated } = props.session;
  const voiceShell = useThreadShell(thread);
  const homeShell = useThreadShell(home);
  const homeState = useEnvironmentThread(home.environmentId, home.threadId);
  const shells = useThreadShells();
  const view = readHomeView({
    homeShell,
    homeMessages: Option.getOrNull(Option.map(homeState.data, (data) => data.messages)),
    shells,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the voice thread's tag lives on the server
  useEffect(() => {
    if (voiceShell !== null) ensureVoiceTag(voiceShell);
  }, [voiceShell]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Home's changes go out through the outbox
  useEffect(() => {
    if (!threadCreated) return;
    for (const text of takeHomeUpdates(thread, view)) voiceNews(thread, text);
  }, [thread, view, threadCreated]);

  return null;
}
