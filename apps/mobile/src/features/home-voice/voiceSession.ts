import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  MessageId,
  RunId,
  ThreadId,
  type AgentCallId,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts/baseSchemas";
import { DEFAULT_PROVIDER_INTERACTION_MODE } from "@t3tools/contracts/providerPolicy";
import { isHomeThreadId } from "@t3tools/contracts/home";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { type VoiceGateAskInput } from "@t3tools/contracts/voiceGate";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime";
import { makeQueuedMessageMetadata } from "../../lib/commandMetadata";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import {
  diffHomeUpdates,
  renderPeerUpdate,
  startHomeUpdateCursor,
  type HomeUpdateCursor,
} from "./homeUpdates";
import type { TranscriptLine } from "./voiceTranscript";
import { VOICE_THREAD_TAG } from "./groupVoiceRelays";
import type { HomeView } from "./homeView";
import { voiceCallInstances } from "./voiceInstances";
import { calledBackBrief, calledBrief } from "./voiceNote";

// Lives here, not in voiceSettings, which reads voiceSessionAtom: Metro breaks on import cycles.
export interface VoiceModeSettings {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelection;
}

export interface AgentCallBrief {
  readonly callId: AgentCallId;
  readonly reason: string;
  readonly opener: string;
}

export interface VoicePeer extends ScopedThreadRef {
  readonly name: string;
}

export interface VoiceSession {
  readonly live?: {
    readonly lines: readonly TranscriptLine[];
    readonly paused: boolean;
  };
  readonly thread: ScopedThreadRef;
  readonly threadCreated: boolean;
  readonly peer: VoicePeer;
  readonly peerCursor: HomeUpdateCursor;
  readonly call: AgentCallBrief | null;
  readonly muted: boolean;
  readonly speaker: boolean;
  readonly liveAtMs: number | null;
}

export const voiceSessionAtom = Atom.make<VoiceSession | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("home-voice:session"),
);

export function startVoiceSession(
  settings: Pick<VoiceModeSettings, "environmentId">,
  peer: VoicePeer,
  view: HomeView,
  call: AgentCallBrief | null,
  muted: boolean,
  live = false,
) {
  appAtomRegistry.set(voiceSessionAtom, {
    thread: { environmentId: settings.environmentId, threadId: ThreadId.make(uuidv4()) },
    threadCreated: false,
    ...(live ? { live: { lines: [], paused: false } } : {}),
    peer,
    peerCursor: startHomeUpdateCursor(view, Date.now()),
    call,
    muted,
    speaker: false,
    liveAtMs: null,
  });
}

export function isOnAgentCall(callId: string): boolean {
  return appAtomRegistry.get(voiceSessionAtom)?.call?.callId === callId;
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

function withBrief({ peer, call }: VoiceSession, text: string): string {
  if (call !== null) return `${calledBrief(peer.name, call.reason, call.opener)}\n\n${text}`;
  return isHomeThreadId(peer.threadId) ? text : `${calledBackBrief(peer.name)}\n\n${text}`;
}

export async function sendVoiceMessage(
  settings: VoiceModeSettings,
  homeSelection: ModelSelection | null,
  thread: ScopedThreadRef,
  text: string,
  messageId: string,
) {
  const session = appAtomRegistry.get(voiceSessionAtom);
  const creates = session?.threadCreated === false;
  if (creates) updateVoiceSession(() => ({ threadCreated: true }));
  const { modelSelection, projectId } = settings;
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(thread.environmentId));
  const { commandId, createdAt } = makeQueuedMessageMetadata();
  try {
    await enqueueThreadOutboxMessage({
      ...thread,
      messageId: MessageId.make(messageId),
      commandId: CommandId.make(commandId),
      text: creates ? withBrief(session, text) : text,
      attachments: [],
      modelSelection: voiceCallInstances(modelSelection, homeSelection, config, projectId).turn,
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

export function takePeerUpdates(view: HomeView): ReadonlyArray<string> {
  const session = appAtomRegistry.get(voiceSessionAtom);
  if (session === null || !session.threadCreated) return [];
  const { updates, cursor } = diffHomeUpdates(view, session.peerCursor);
  if (cursor !== session.peerCursor) updateVoiceSession(() => ({ peerCursor: cursor }));
  return updates.map((update) => renderPeerUpdate(session.peer.name, update));
}

export function sendPeerNews(thread: ScopedThreadRef, text: string) {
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
