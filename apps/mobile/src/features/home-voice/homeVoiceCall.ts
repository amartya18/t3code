import { userHomeThreadRef } from "@t3tools/client-runtime/state/home";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import {
  callerNameFor,
  type EnvironmentId,
  isHomeThreadId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import type { NavigationState, PartialState } from "@react-navigation/native";
import * as Option from "effect/Option";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { findLinkedRoute } from "../../lib/appLinking";
import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { userHomeAtom } from "../../state/home";
import { environmentThreads, environmentThreadShells } from "../../state/threads";
import { readHomeView } from "./homeView";
import { startVoiceSession, voiceSessionAtom, type VoiceSessionCall } from "./voiceSession";
import {
  storedVoiceSettingsLoaded,
  voiceModeSettingsOnAtom,
  type VoiceModeSettings,
} from "./voiceSettings";

export const VOICE_CALL_LINK_WAIT_MS = 20_000;

export type VoicePeerTarget = ScopedThreadRef | ThreadId;

export interface VoiceCallStart {
  readonly settings: VoiceModeSettings;
  readonly peerShell: EnvironmentThreadShell;
}

function findPeerShell(
  peer: VoicePeerTarget | null,
  shells: ReadonlyArray<EnvironmentThreadShell>,
): EnvironmentThreadShell | undefined {
  if (peer === null) return undefined;
  return shells.find((shell) =>
    typeof peer === "string"
      ? shell.id === peer
      : shell.environmentId === peer.environmentId && shell.id === peer.threadId,
  );
}

export function voiceCallStart(input: {
  readonly peer: VoicePeerTarget | null;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly settingsOn: (environmentId: EnvironmentId) => VoiceModeSettings | null;
}): VoiceCallStart | null {
  const peerShell = findPeerShell(input.peer, input.shells);
  const settings = peerShell === undefined ? null : input.settingsOn(peerShell.environmentId);
  return peerShell === undefined || settings === null ? null : { settings, peerShell };
}

export function firstValue<A>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<A | null>,
  timeoutMs: number,
): Promise<A | null> {
  const now = registry.get(atom);
  if (now !== null) return Promise.resolve(now);
  return new Promise((resolve) => {
    const stop = registry.subscribe(atom, (value) => {
      if (value === null) return;
      clearTimeout(timer);
      stop();
      resolve(value);
    });
    const timer = setTimeout(() => {
      stop();
      resolve(null);
    }, timeoutMs);
  });
}

export async function openVoiceCall(options: {
  readonly peer?: VoicePeerTarget;
  readonly waitMs: number;
  readonly call?: VoiceSessionCall;
  readonly stillWanted?: () => boolean;
}): Promise<boolean> {
  if (appAtomRegistry.get(voiceSessionAtom) === null) {
    await storedVoiceSettingsLoaded;
    const ready = Atom.make((get) =>
      voiceCallStart({
        peer: options.peer ?? userHomeThreadRef(get(userHomeAtom)),
        shells: get(environmentThreadShells.threadShellsAtom),
        settingsOn: (environmentId) => get(voiceModeSettingsOnAtom(environmentId)),
      }),
    );
    const start = await firstValue(appAtomRegistry, ready, options.waitMs);
    if (options.stillWanted?.() === false) return false;
    if (start === null) {
      alertVoiceCallUnavailable(options.peer ?? null);
      return false;
    }
    if (appAtomRegistry.get(voiceSessionAtom) === null) startCall(start, options.call ?? null);
  }
  const live = appAtomRegistry.get(voiceSessionAtom)?.call?.callId;
  if (options.call !== undefined && live !== options.call.callId) return false;
  whenRootNavigationReady(() => rootNavigationRef.navigate("VoiceCall"));
  return true;
}

function startCall({ settings, peerShell }: VoiceCallStart, call: VoiceSessionCall | null) {
  const peer = { environmentId: peerShell.environmentId, threadId: peerShell.id };
  const peerState = AsyncResult.getOrElse(
    appAtomRegistry.get(environmentThreads.stateAtom(peer.environmentId, peer.threadId)),
    () => EMPTY_ENVIRONMENT_THREAD_STATE,
  );
  startVoiceSession({
    settings,
    peer,
    peerName: call?.callerName ?? callerNameFor(peerShell.id, peerShell.title),
    view: readHomeView({
      homeShell: peerShell,
      homeMessages: Option.getOrNull(Option.map(peerState.data, (data) => data.messages)),
      shells: isHomeThreadId(peerShell.id)
        ? appAtomRegistry.get(environmentThreadShells.threadShellsAtom)
        : [],
    }),
    nowMs: Date.now(),
    call,
  });
}

function alertVoiceCallUnavailable(target: VoicePeerTarget | null) {
  const peer = target ?? userHomeThreadRef(appAtomRegistry.get(userHomeAtom));
  const peerShell = findPeerShell(
    peer,
    appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
  );
  if (peerShell !== undefined) {
    Dialog.alert(
      m(msg("No Voice project")),
      m(
        msg(
          "Voice mode needs a project titled Voice on the machine of the thread you're talking to. Add one, or pick another project in Voice settings.",
        ),
      ),
    );
    return;
  }
  if (peer !== null && !isHomeThreadId(typeof peer === "string" ? peer : peer.threadId)) {
    Dialog.alert(
      m(msg("That thread isn't connected")),
      m(msg("The voice call needs that thread's machine. Try again once it's online.")),
    );
    return;
  }
  Dialog.alert(
    m(msg("Home isn't connected")),
    m(msg("The voice call needs Home's machine. Try again once it's online.")),
  );
}

export function takeVoiceCallLink(
  state: PartialState<NavigationState> | undefined,
): PartialState<NavigationState> | undefined {
  if (findLinkedRoute(state, ["VoiceCall"]) === undefined) return state;
  void openVoiceCall({ waitMs: VOICE_CALL_LINK_WAIT_MS });
  return undefined;
}
