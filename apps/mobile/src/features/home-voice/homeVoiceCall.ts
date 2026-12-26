import {
  AVAILABLE_CONNECTION_STATE,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import { callerNameFor } from "@t3tools/contracts/agentCall";
import { isHomeThreadId } from "@t3tools/contracts/home";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { NavigationState, PartialState } from "@react-navigation/native";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { environmentCatalog } from "../../connection/catalog";
import { m } from "../../i18n/messages";
import { findLinkedRoute } from "../../lib/appLinking";
import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { firstAtomValue } from "../../state/first-atom-value";
import { homesAtom } from "../../state/home";
import { environmentShell } from "../../state/shell";
import { environmentThreads, environmentThreadShells } from "../../state/threads";
import { readHomeView } from "./homeView";
import { VOICE_SUPPORT } from "./voiceEngine";
import {
  endVoiceSession,
  isOnAgentCall,
  startVoiceSession,
  voiceSessionAtom,
  type AgentCallBrief,
} from "./voiceSession";
import {
  storedVoiceSettingsLoaded,
  voiceSettingsOnAtom,
  type VoiceModeSettings,
} from "./voiceSettings";

export const VOICE_CALL_LINK_WAIT_MS = 20_000;

interface PeerTarget {
  readonly environmentId?: EnvironmentId;
  readonly threadId: ThreadId;
}

interface PeerAddress {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly shell: EnvironmentThreadShell | null;
}

export type AgentCallWanted = () => { readonly muted: boolean } | null;

type Reach = "up" | "coming" | "down";
type Read = <A>(atom: Atom.Atom<A>) => A;

const connectionOf = (get: Read, environmentId: EnvironmentId) =>
  AsyncResult.getOrElse(
    get(environmentCatalog.stateAtom(environmentId)),
    () => AVAILABLE_CONNECTION_STATE,
  );

function reach(
  get: Read,
  environmentId: EnvironmentId,
  staleFailures: ReadonlySet<SupervisorConnectionState>,
): Reach {
  if (get(environmentCatalog.catalogValueAtom).entries.get(environmentId)?.enabled !== true) {
    return "down";
  }
  const state = connectionOf(get, environmentId);
  if (state.phase === "connected") return "up";
  if (
    state === AVAILABLE_CONNECTION_STATE ||
    state.phase === "connecting" ||
    staleFailures.has(state)
  ) {
    return "coming";
  }
  return state.phase === "backoff" && state.lastFailure === null ? "coming" : "down";
}

function retryStaleFailures(): ReadonlySet<SupervisorConnectionState> {
  const staleFailures = new Set<SupervisorConnectionState>();
  const get: Read = (atom) => appAtomRegistry.get(atom);
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    if (reach(get, environmentId, staleFailures) !== "down") continue;
    staleFailures.add(connectionOf(get, environmentId));
    void runAtomCommand(appAtomRegistry, environmentCatalog.retryNow, environmentId);
  }
  return staleFailures;
}

function threadsKnown(get: Read, staleFailures: ReadonlySet<SupervisorConnectionState>) {
  const catalog = get(environmentCatalog.catalogValueAtom);
  return (
    catalog.isReady &&
    [...enabledEnvironmentIds(catalog)].every(
      (environmentId) =>
        get(environmentShell.statusAtom(environmentId)) === "live" ||
        reach(get, environmentId, staleFailures) === "down",
    )
  );
}

const findShell = (
  shells: ReadonlyArray<EnvironmentThreadShell>,
  peer: PeerTarget | null,
): EnvironmentThreadShell | null =>
  shells.find(
    (shell) =>
      shell.id === peer?.threadId &&
      (peer.environmentId ?? shell.environmentId) === shell.environmentId,
  ) ?? null;

const addressOf = (shell: EnvironmentThreadShell | null): PeerAddress | null =>
  shell && { environmentId: shell.environmentId, threadId: shell.id, shell };

function locatePeer(
  get: Read,
  target: PeerTarget | undefined,
  staleFailures: ReadonlySet<SupervisorConnectionState>,
): PeerAddress | null {
  const shells = get(environmentThreadShells.threadShellsAtom);
  if (target?.environmentId !== undefined) {
    const { environmentId, threadId } = target;
    return { environmentId, threadId, shell: findShell(shells, target) };
  }
  const homes = get(homesAtom);
  const home = homes[0] ?? null;
  if (target === undefined) return addressOf(findShell(shells, home));
  if (isHomeThreadId(target.threadId)) {
    return addressOf(
      findShell(shells, homes.find((each) => each.threadId === target.threadId) ?? home),
    );
  }
  const shell = findShell(shells, target);
  if (shell === null && !threadsKnown(get, staleFailures)) return null;
  return addressOf(
    shell !== null && shell.archivedAt === null && shell.deletedAt === null
      ? shell
      : findShell(shells, home),
  );
}

type CallPlan =
  | { readonly unreachable: EnvironmentId }
  | { readonly peer: PeerAddress; readonly settings: Pick<VoiceModeSettings, "environmentId"> };

export async function openVoiceCall(options: {
  readonly peer?: PeerTarget;
  readonly waitMs: number;
  readonly live?: boolean;
  readonly agentCall?: AgentCallBrief & { readonly callerName: string };
  readonly wanted?: AgentCallWanted;
}): Promise<boolean> {
  const { agentCall = null, wanted = () => ({ muted: false }) } = options;
  const live =
    options.live === true &&
    agentCall === null &&
    options.peer !== undefined &&
    isHomeThreadId(options.peer.threadId);
  if (!live && VOICE_SUPPORT !== "available") {
    Dialog.alert(
      m(msg("Voice is off on iOS 26.4 and later, where it crashes for now")),
      m(
        msg(
          "You can still call Main if your server offers GPT-Live. Turn it on in Settings → Voice, then tap the voice button in Main.",
        ),
      ),
    );
    return false;
  }
  await storedVoiceSettingsLoaded;
  if (appAtomRegistry.get(voiceSessionAtom) === null) {
    const failFast = agentCall === null;
    const staleFailures = failFast ? retryStaleFailures() : new Set<SupervisorConnectionState>();
    const peerAtom = Atom.make((get) => locatePeer(get, options.peer, staleFailures));
    const plan = await firstAtomValue(
      Atom.make((get): CallPlan | null => {
        const peer = get(peerAtom);
        if (peer === null) return null;
        if (failFast && reach(get, peer.environmentId, staleFailures) === "down") {
          return { unreachable: peer.environmentId };
        }
        const settings = live
          ? { environmentId: peer.environmentId }
          : get(voiceSettingsOnAtom(peer.environmentId));
        return settings === null ? null : { peer, settings };
      }),
      options.waitMs,
    );
    const want = wanted();
    if (want === null) return false;
    if (plan === null) {
      const located = appAtomRegistry.get(peerAtom);
      const live =
        located !== null &&
        appAtomRegistry.get(environmentShell.statusAtom(located.environmentId)) === "live";
      alertUnavailable(options.peer, live);
      return false;
    }
    if ("unreachable" in plan) {
      alertUnreachable(plan.unreachable);
      return false;
    }
    if (appAtomRegistry.get(voiceSessionAtom) === null) {
      const { peer, settings } = plan;
      const { environmentId, threadId } = peer;
      const name = agentCall?.callerName ?? callerNameFor(threadId, peer.shell?.title);
      startVoiceSession(
        settings,
        { environmentId, threadId, name },
        peerView(peer),
        agentCall,
        want.muted,
        live,
      );
      if (failFast) void hangUpIfUnreachable(environmentId, staleFailures, options.waitMs);
    }
  }
  if (agentCall !== null && !isOnAgentCall(agentCall.callId)) return false;
  whenRootNavigationReady(() => rootNavigationRef.navigate("VoiceCall"));
  return true;
}

async function hangUpIfUnreachable(
  environmentId: EnvironmentId,
  staleFailures: ReadonlySet<SupervisorConnectionState>,
  waitMs: number,
) {
  const peer = appAtomRegistry.get(voiceSessionAtom)?.peer;
  const reached = await firstAtomValue(
    Atom.make((get) => {
      const now = reach(get, environmentId, staleFailures);
      return now === "coming" ? null : now;
    }),
    waitMs,
  );
  if (reached === "up" || appAtomRegistry.get(voiceSessionAtom)?.peer !== peer) return;
  endVoiceSession();
  alertUnreachable(environmentId);
}

function peerView(peer: PeerAddress) {
  const state = AsyncResult.getOrElse(
    appAtomRegistry.get(environmentThreads.stateAtom(peer.environmentId, peer.threadId)),
    () => EMPTY_ENVIRONMENT_THREAD_STATE,
  );
  return readHomeView({
    homeShell: peer.shell,
    homeMessages: Option.getOrNull(state.data)?.messages ?? null,
    shells: isHomeThreadId(peer.threadId)
      ? appAtomRegistry.get(environmentThreadShells.threadShellsAtom)
      : [],
  });
}

function alertUnavailable(peer: PeerTarget | undefined, live: boolean) {
  if (live) {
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

function alertUnreachable(environmentId: EnvironmentId) {
  const entry = appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.get(environmentId);
  const machine = entry?.target.label ?? environmentId;
  Dialog.alert(
    m(msg`${{ machine }} isn't connected`),
    m(msg`The voice call needs ${{ machine }}. Try again once it's online.`),
  );
}

export function takeVoiceCallLink(
  state: PartialState<NavigationState> | undefined,
): PartialState<NavigationState> | undefined {
  if (findLinkedRoute(state, ["VoiceCall"]) === undefined) return state;
  void openVoiceCall({ waitMs: VOICE_CALL_LINK_WAIT_MS });
  return undefined;
}
