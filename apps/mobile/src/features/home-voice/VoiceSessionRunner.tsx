import { useAtomValue } from "@effect/atom-react";
import { isHomeThreadId } from "@t3tools/contracts/home";
import * as Option from "effect/Option";
import { useEffect } from "react";

import { useThreadShell, useThreadShells } from "../../state/entities";
import { useEnvironmentThread } from "../../state/threads";
import { LiveVoiceRunner } from "./liveVoice";
import { VOICE_THREAD_TAG } from "./groupVoiceRelays";
import { readHomeView } from "./homeView";
import { useVoiceSpeech, voiceNews } from "./useVoiceSpeech";
import { watchVoiceOutbox } from "./voiceDiagnostics";
import {
  tagVoiceThread,
  takePeerUpdates,
  voiceSessionAtom,
  type VoiceSession,
} from "./voiceSession";

export function VoiceSessionRunner() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- uploads follow app state for the app's life
  useEffect(watchVoiceOutbox, []);
  const session = useAtomValue(voiceSessionAtom);
  return session === null ? null : session.live ? (
    <LiveVoiceRunner key={session.thread.threadId} session={session} />
  ) : (
    <LiveVoiceSession key={session.thread.threadId} session={session} />
  );
}

function LiveVoiceSession(props: { readonly session: VoiceSession }) {
  const { thread, peer, threadCreated } = props.session;
  const voiceShell = useThreadShell(thread);
  const peerState = useEnvironmentThread(peer.environmentId, peer.threadId);
  const shells = useThreadShells();
  const view = readHomeView({
    homeShell: useThreadShell(peer),
    homeMessages: Option.getOrNull(peerState.data)?.messages ?? null,
    shells: isHomeThreadId(peer.threadId) ? shells : [],
  });
  useVoiceSpeech(props.session, view.active);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the voice thread's tag lives on the server
  useEffect(() => {
    if (voiceShell === null || voiceShell.source.tags?.includes(VOICE_THREAD_TAG)) return;
    tagVoiceThread(thread);
  }, [thread, voiceShell]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the peer's changes go out through the speech driver
  useEffect(() => {
    if (threadCreated) takePeerUpdates(view).forEach(voiceNews);
  }, [view, threadCreated]);

  return null;
}
