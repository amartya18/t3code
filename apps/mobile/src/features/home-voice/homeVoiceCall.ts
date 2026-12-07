import { userHomeThreadRef } from "@t3tools/client-runtime/state/home";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { NavigationState, PartialState } from "@react-navigation/native";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { findLinkedRoute } from "../../lib/appLinking";
import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { userHomeAtom } from "../../state/home";
import { environmentThreads, environmentThreadShells } from "../../state/threads";
import { readHomeView } from "./homeView";
import { VOICE_SUPPORT } from "./voiceEngine";
import { startVoiceSession, voiceSessionAtom } from "./voiceSession";
import { storedVoiceSettingsLoaded, voiceModeSettingsAtom } from "./voiceSettings";

export const VOICE_CALL_LINK_WAIT_MS = 20_000;

export async function openHomeVoiceCall(options: {
  readonly home?: ScopedThreadRef;
  readonly waitMs: number;
}) {
  if (VOICE_SUPPORT !== "available") {
    Dialog.alert(m(msg("Voice is off on iOS 26.4 and later, where it crashes for now")));
    return;
  }
  await storedVoiceSettingsLoaded;
  if (appAtomRegistry.get(voiceSessionAtom) === null) {
    const homeShell = await homeShellWithin(options.waitMs, options.home);
    const settings = appAtomRegistry.get(voiceModeSettingsAtom);
    if (settings === null) {
      Dialog.alert(
        m(msg("No Voice project")),
        m(
          msg(
            "Voice mode needs a project titled Voice on Home's machine. Add one, or pick another project in Voice settings.",
          ),
        ),
      );
      return;
    }
    if (homeShell === null) {
      Dialog.alert(
        m(msg("Home isn't connected")),
        m(msg("The voice call needs Home's machine. Try again once it's online.")),
      );
      return;
    }
    const home = { environmentId: homeShell.environmentId, threadId: homeShell.id };
    const homeState = AsyncResult.getOrElse(
      appAtomRegistry.get(environmentThreads.stateAtom(home.environmentId, home.threadId)),
      () => EMPTY_ENVIRONMENT_THREAD_STATE,
    );
    const view = readHomeView({
      homeShell,
      homeMessages: Option.getOrNull(homeState.data)?.messages ?? null,
      shells: appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
    });
    if (appAtomRegistry.get(voiceSessionAtom) === null) startVoiceSession(settings, home, view);
  }
  whenRootNavigationReady(() => rootNavigationRef.navigate("VoiceCall"));
}

function homeShellWithin(waitMs: number, picked: ScopedThreadRef | undefined) {
  const readyAtom = Atom.make((get) => {
    const home = picked ?? userHomeThreadRef(get(userHomeAtom));
    if (get(voiceModeSettingsAtom) === null) return null;
    return (
      get(environmentThreadShells.threadShellsAtom).find(
        (shell) => shell.environmentId === home?.environmentId && shell.id === home.threadId,
      ) ?? null
    );
  });
  return new Promise<Atom.Type<typeof readyAtom>>((resolve) => {
    const finish = (shell: Atom.Type<typeof readyAtom>) => {
      clearTimeout(timer);
      stop();
      resolve(shell);
    };
    const timer = setTimeout(() => finish(null), waitMs);
    const stop = appAtomRegistry.subscribe(readyAtom, (shell) => {
      if (shell !== null) finish(shell);
    });
    const now = appAtomRegistry.get(readyAtom);
    if (now !== null) finish(now);
  });
}

export function takeVoiceCallLink(
  state: PartialState<NavigationState> | undefined,
): PartialState<NavigationState> | undefined {
  if (findLinkedRoute(state, ["VoiceCall"]) === undefined) return state;
  void openHomeVoiceCall({ waitMs: VOICE_CALL_LINK_WAIT_MS });
  return undefined;
}
