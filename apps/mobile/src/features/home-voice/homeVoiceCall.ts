import { userHomeThreadRef } from "@t3tools/client-runtime/state/home";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import {
  callerNameFor,
  isHomeThreadId,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import type { NavigationState, PartialState } from "@react-navigation/native";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { findLinkedRoute } from "../../lib/appLinking";
import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { firstAtomValue } from "../../state/first-atom-value";
import { userHomeAtom } from "../../state/home";
import { environmentThreads, environmentThreadShells } from "../../state/threads";
import { readHomeView } from "./homeView";
import { VOICE_SUPPORT } from "./voiceEngine";
import {
  isOnAgentCall,
  startVoiceSession,
  voiceSessionAtom,
  type AgentCallBrief,
} from "./voiceSession";
import { storedVoiceSettingsLoaded, voiceSettingsOnAtom } from "./voiceSettings";

export const VOICE_CALL_LINK_WAIT_MS = 20_000;

/** Phone's Recents keep only the thread id, so a call back has no environment. */
interface PeerTarget {
  readonly environmentId?: EnvironmentId;
  readonly threadId: ThreadId;
}

export type AgentCallWanted = () => { readonly muted: boolean } | null;

const peerShellAtom = (target: PeerTarget | undefined) =>
  Atom.make((get) => {
    const peer = target ?? userHomeThreadRef(get(userHomeAtom));
    return (
      get(environmentThreadShells.threadShellsAtom).find(
        (shell) =>
          shell.id === peer?.threadId &&
          (peer.environmentId ?? shell.environmentId) === shell.environmentId,
      ) ?? null
    );
  });

export async function openVoiceCall(options: {
  readonly peer?: PeerTarget;
  readonly waitMs: number;
  readonly agentCall?: AgentCallBrief & { readonly callerName: string };
  readonly wanted?: AgentCallWanted;
}): Promise<boolean> {
  const { agentCall = null, wanted = () => ({ muted: false }) } = options;
  if (VOICE_SUPPORT !== "available") {
    Dialog.alert(m(msg("Voice is off on iOS 26.4 and later, where it crashes for now")));
    return false;
  }
  await storedVoiceSettingsLoaded;
  if (appAtomRegistry.get(voiceSessionAtom) === null) {
    const shellAtom = peerShellAtom(options.peer);
    const start = await firstAtomValue(
      Atom.make((get) => {
        const shell = get(shellAtom);
        const settings = get(voiceSettingsOnAtom(shell?.environmentId));
        return shell === null || settings === null ? null : { shell, settings };
      }),
      options.waitMs,
    );
    const want = wanted();
    if (want === null) return false;
    if (start === null) {
      alertUnavailable(options.peer, appAtomRegistry.get(shellAtom) !== null);
      return false;
    }
    if (appAtomRegistry.get(voiceSessionAtom) === null) {
      const { shell, settings } = start;
      const name = agentCall?.callerName ?? callerNameFor(shell.id, shell.title);
      const peer = { environmentId: shell.environmentId, threadId: shell.id, name };
      startVoiceSession(settings, peer, peerView(shell), agentCall, want.muted);
    }
  }
  if (agentCall !== null && !isOnAgentCall(agentCall.callId)) return false;
  whenRootNavigationReady(() => rootNavigationRef.navigate("VoiceCall"));
  return true;
}

function peerView(shell: EnvironmentThreadShell) {
  const state = AsyncResult.getOrElse(
    appAtomRegistry.get(environmentThreads.stateAtom(shell.environmentId, shell.id)),
    () => EMPTY_ENVIRONMENT_THREAD_STATE,
  );
  return readHomeView({
    homeShell: shell,
    homeMessages: Option.getOrNull(state.data)?.messages ?? null,
    shells: isHomeThreadId(shell.id)
      ? appAtomRegistry.get(environmentThreadShells.threadShellsAtom)
      : [],
  });
}

function alertUnavailable(peer: PeerTarget | undefined, connected: boolean) {
  if (connected) {
    Dialog.alert(
      m(msg("No Voice project")),
      m(
        msg(
          "Voice mode needs a project titled Voice on the machine of the thread you're talking to. Add one, or pick another project in Voice settings.",
        ),
      ),
    );
  } else if (peer === undefined || isHomeThreadId(peer.threadId)) {
    Dialog.alert(
      m(msg("Home isn't connected")),
      m(msg("The voice call needs Home's machine. Try again once it's online.")),
    );
  } else {
    Dialog.alert(
      m(msg("That thread isn't connected")),
      m(msg("The voice call needs that thread's machine. Try again once it's online.")),
    );
  }
}

export function takeVoiceCallLink(
  state: PartialState<NavigationState> | undefined,
): PartialState<NavigationState> | undefined {
  if (findLinkedRoute(state, ["VoiceCall"]) === undefined) return state;
  void openVoiceCall({ waitMs: VOICE_CALL_LINK_WAIT_MS });
  return undefined;
}
