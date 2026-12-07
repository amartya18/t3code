import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { useEffect } from "react";

import { useThreadShell, useThreadShells } from "../../state/entities";
import { useEnvironmentThread } from "../../state/threads";
import { VOICE_THREAD_TAG } from "./groupVoiceRelays";
import { readHomeView } from "./homeView";
import { useVoiceSpeech, voiceNews } from "./useVoiceSpeech";
import { watchVoiceOutbox } from "./voiceDiagnostics";
import {
  tagVoiceThread,
  takeHomeUpdates,
  voiceSessionAtom,
  type VoiceSession,
} from "./voiceSession";

export function VoiceSessionRunner() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- uploads follow app state for the app's life
  useEffect(watchVoiceOutbox, []);
  const session = useAtomValue(voiceSessionAtom);
  return session === null ? null : (
    <LiveVoiceSession key={session.thread.threadId} session={session} />
  );
}

function LiveVoiceSession(props: { readonly session: VoiceSession }) {
  const { thread, home, threadCreated } = props.session;
  useVoiceSpeech(props.session);
  const voiceShell = useThreadShell(thread);
  const homeState = useEnvironmentThread(home.environmentId, home.threadId);
  const view = readHomeView({
    homeShell: useThreadShell(home),
    homeMessages: Option.getOrNull(homeState.data)?.messages ?? null,
    shells: useThreadShells(),
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the voice thread's tag lives on the server
  useEffect(() => {
    if (voiceShell === null || voiceShell.source.tags?.includes(VOICE_THREAD_TAG)) return;
    tagVoiceThread(thread);
  }, [thread, voiceShell]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Home's changes go out through the speech driver
  useEffect(() => {
    if (threadCreated) takeHomeUpdates(view).forEach(voiceNews);
  }, [view, threadCreated]);

  return null;
}
