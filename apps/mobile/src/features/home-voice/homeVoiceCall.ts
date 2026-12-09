import {
  AVAILABLE_CONNECTION_STATE,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { userHomeThreadRef } from "@t3tools/client-runtime/state/home";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
import { environmentCatalog } from "../../connection/catalog";
import { m } from "../../i18n/messages";
import { findLinkedRoute } from "../../lib/appLinking";
import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { firstAtomValue } from "../../state/first-atom-value";
import { userHomeAtom } from "../../state/home";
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

/** Phone's Recents keep only the thread id, so a call back has no environment. */
interface PeerTarget {
  readonly environmentId?: EnvironmentId;
  readonly threadId: ThreadId;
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

function peerShell(
  get: Read,
  target: PeerTarget | undefined,
  staleFailures: ReadonlySet<SupervisorConnectionState>,
) {
  const shells = get(environmentThreadShells.threadShellsAtom);
  const home = userHomeThreadRef(get(userHomeAtom));
  if (target === undefined) return findShell(shells, home);
  if (target.environmentId !== undefined) return findShell(shells, target);
  // Recents keep a thread id for good, so an old Home or a thread that is gone calls today's Home.
  if (isHomeThreadId(target.threadId)) return findShell(shells, home);
  const shell = findShell(shells, target);
  if (shell === null && !threadsKnown(get, staleFailures)) return null;
  return shell !== null && shell.archivedAt === null && shell.deletedAt === null
    ? shell
    : findShell(shells, home);
}

type CallPlan =
  | { readonly unreachable: EnvironmentId }
  | { readonly shell: EnvironmentThreadShell; readonly settings: VoiceModeSettings };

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
    const failFast = agentCall === null;
    const staleFailures = failFast ? retryStaleFailures() : new Set<SupervisorConnectionState>();
    const shellAtom = Atom.make((get) => peerShell(get, options.peer, staleFailures));
    const plan = await firstAtomValue(
      Atom.make((get): CallPlan | null => {
        const shell = get(shellAtom);
        if (shell === null) return null;
        if (failFast && reach(get, shell.environmentId, staleFailures) === "down") {
          return { unreachable: shell.environmentId };
        }
        const settings = get(voiceSettingsOnAtom(shell.environmentId));
        return settings === null ? null : { shell, settings };
      }),
      options.waitMs,
    );
    const want = wanted();
    if (want === null) return false;
    if (plan === null) {
      alertUnavailable(options.peer, appAtomRegistry.get(shellAtom) !== null);
      return false;
    }
    if ("unreachable" in plan) {
      alertUnreachable(plan.unreachable);
      return false;
    }
    if (appAtomRegistry.get(voiceSessionAtom) === null) {
      const { shell, settings } = plan;
      const name = agentCall?.callerName ?? callerNameFor(shell.id, shell.title);
      const peer = { environmentId: shell.environmentId, threadId: shell.id, name };
      startVoiceSession(settings, peer, peerView(shell), agentCall, want.muted);
      if (failFast) void hangUpIfUnreachable(shell.environmentId, staleFailures, options.waitMs);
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

function alertUnreachable(environmentId: EnvironmentId) {
  const entry = appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.get(environmentId);
  const machine = entry?.target.label ?? environmentId;
  Dialog.alert(
    m(msg("{machine} isn't connected", { machine })),
    m(msg("The voice call needs {machine}. Try again once it's online.", { machine })),
  );
}

export function takeVoiceCallLink(
  state: PartialState<NavigationState> | undefined,
): PartialState<NavigationState> | undefined {
  if (findLinkedRoute(state, ["VoiceCall"]) === undefined) return state;
  void openVoiceCall({ waitMs: VOICE_CALL_LINK_WAIT_MS });
  return undefined;
}
