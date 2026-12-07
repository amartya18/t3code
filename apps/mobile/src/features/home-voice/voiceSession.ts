import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  RunId,
  ThreadId,
  WS_METHODS,
  type ScopedThreadRef,
  type VoiceGateAskInput,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { makeQueuedMessageMetadata } from "../../lib/commandMetadata";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import {
  diffHomeUpdates,
  renderHomeUpdate,
  startHomeUpdateCursor,
  type HomeUpdateCursor,
} from "./homeUpdates";
import { VOICE_THREAD_TAG } from "./groupVoiceRelays";
import type { HomeView } from "./homeView";
import { voiceTurnSelection } from "./voiceInstances";
import type { VoiceModeSettings } from "./voiceSettings";

export interface VoiceSession {
  readonly thread: ScopedThreadRef;
  readonly threadCreated: boolean;
  readonly home: ScopedThreadRef;
  readonly homeCursor: HomeUpdateCursor;
  readonly muted: boolean;
  readonly speaker: boolean;
  readonly liveAtMs: number | null;
}

export const voiceSessionAtom = Atom.make<VoiceSession | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("home-voice:session"),
);

export function startVoiceSession(
  settings: VoiceModeSettings,
  home: ScopedThreadRef,
  view: HomeView,
) {
  appAtomRegistry.set(voiceSessionAtom, {
    thread: { environmentId: settings.environmentId, threadId: ThreadId.make(uuidv4()) },
    threadCreated: false,
    home,
    homeCursor: startHomeUpdateCursor(view, Date.now()),
    muted: false,
    speaker: false,
    liveAtMs: null,
  });
}

export function endVoiceSession() {
  appAtomRegistry.set(voiceSessionAtom, null);
}

export function updateVoiceSession(change: (session: VoiceSession) => Partial<VoiceSession>) {
  const session = appAtomRegistry.get(voiceSessionAtom);
  if (session !== null) {
    appAtomRegistry.set(voiceSessionAtom, { ...session, ...change(session) });
  }
}

export async function sendVoiceMessage(
  settings: VoiceModeSettings,
  thread: ScopedThreadRef,
  text: string,
  messageId: string,
) {
  const creates = appAtomRegistry.get(voiceSessionAtom)?.threadCreated === false;
  if (creates) updateVoiceSession(() => ({ threadCreated: true }));
  const { modelSelection, projectId } = settings;
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(thread.environmentId));
  const { commandId, createdAt } = makeQueuedMessageMetadata();
  try {
    await enqueueThreadOutboxMessage({
      ...thread,
      messageId: MessageId.make(messageId),
      commandId: CommandId.make(commandId),
      text,
      attachments: [],
      modelSelection: voiceTurnSelection(modelSelection, config, projectId),
      // Home's MCP access check refuses senders in a narrower mode; the project's deny list keeps tools narrow.
      runtimeMode: "full-access",
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      creation: creates
        ? { projectId, workspaceMode: "local", branch: null, worktreePath: null }
        : undefined,
      createdAt,
    });
  } catch (error) {
    if (creates) updateVoiceSession(() => ({ threadCreated: false }));
    throw error;
  }
}

export function takeHomeUpdates(view: HomeView): ReadonlyArray<string> {
  const session = appAtomRegistry.get(voiceSessionAtom);
  if (session === null || !session.threadCreated) return [];
  const { updates, cursor } = diffHomeUpdates(view, session.homeCursor);
  if (cursor !== session.homeCursor) updateVoiceSession(() => ({ homeCursor: cursor }));
  return updates.map(renderHomeUpdate);
}

export function sendHomeNews(thread: ScopedThreadRef, text: string) {
  const { messageId, commandId, createdAt } = makeQueuedMessageMetadata();
  return enqueueThreadOutboxMessage({
    ...thread,
    messageId: MessageId.make(messageId),
    commandId: CommandId.make(commandId),
    text,
    attachments: [],
    dispatchMode: "queue",
    createdAt,
  });
}

const dispatchCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "home-voice:dispatch",
  tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
});

const askGate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "home-voice:gate-ask",
  tag: WS_METHODS.voiceGateAsk,
});

const holdGate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "home-voice:gate-hold",
  tag: WS_METHODS.voiceGateHold,
});

export const voiceGateAtom = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "home-voice:gate",
  tag: WS_METHODS.voiceGateOpen,
  idleTtlMs: 0,
});

const QUIET = { reportFailure: false };

function unwrap<A, E>(result: AtomCommandResult<A, E>): A {
  if (result._tag === "Success") return result.value;
  throw squashAtomCommandFailure(result);
}

export async function askVoiceGate(
  { environmentId, threadId }: ScopedThreadRef,
  question: Omit<VoiceGateAskInput, "callId">,
) {
  const input = { callId: threadId, ...question };
  return unwrap(await runAtomCommand(appAtomRegistry, askGate, { environmentId, input }, QUIET));
}

export async function holdVoiceSends({ environmentId, threadId }: ScopedThreadRef, held: boolean) {
  const input = { callId: threadId, held };
  unwrap(await runAtomCommand(appAtomRegistry, holdGate, { environmentId, input }, QUIET));
}

export async function stopVoiceRun(
  { environmentId, threadId }: ScopedThreadRef,
  runId: string,
  queued: boolean,
) {
  const input = {
    type: queued ? ("queued-run.cancel" as const) : ("run.interrupt" as const),
    commandId: CommandId.make(makeQueuedMessageMetadata().commandId),
    threadId,
    runId: RunId.make(runId),
  };
  unwrap(await runAtomCommand(appAtomRegistry, dispatchCommand, { environmentId, input }, QUIET));
}

export function tagVoiceThread({ environmentId, threadId }: ScopedThreadRef) {
  void runAtomCommand(appAtomRegistry, dispatchCommand, {
    environmentId,
    input: {
      type: "thread.tag.set",
      commandId: CommandId.make(makeQueuedMessageMetadata().commandId),
      threadId,
      tag: VOICE_THREAD_TAG,
      tagged: true,
    },
  });
}
