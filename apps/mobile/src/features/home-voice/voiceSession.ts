import {
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  isHomeThreadId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  type ProjectId,
  RunId,
  ThreadId,
  type AgentCallId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { makeQueuedMessageMetadata } from "../../lib/commandMetadata";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import { withCallBackBrief, withCallBrief, type CallBriefSource } from "./callBrief";
import {
  diffHomeUpdates,
  renderPeerUpdate,
  startHomeUpdateCursor,
  type HomeUpdateCursor,
} from "./homeUpdates";
import type { HomeView } from "./homeView";
import { voiceInstanceEnabled, voiceTurnSelection } from "./voiceInstances";
import { voiceLog } from "./voiceDiagnostics";
import type { VoiceModeSettings } from "./voiceSettings";

export const VOICE_THREAD_TAG = "voice";

export interface VoiceSessionCall extends CallBriefSource {
  readonly callId: AgentCallId;
  readonly callerThreadId: ThreadId;
}

export interface VoiceSession extends HomeUpdateCursor {
  readonly thread: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly threadCreated: boolean;
  readonly peer: ScopedThreadRef;
  readonly peerName: string;
  readonly call: VoiceSessionCall | null;
  readonly muted: boolean;
  readonly speaker: boolean;
  readonly liveAtMs: number | null;
}

export const voiceSessionAtom = Atom.make<VoiceSession | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("home-voice:session"),
);

const sameThread = (left: ScopedThreadRef, right: ScopedThreadRef) =>
  left.environmentId === right.environmentId && left.threadId === right.threadId;

export function startVoiceSession(input: {
  readonly settings: VoiceModeSettings;
  readonly peer: ScopedThreadRef;
  readonly peerName: string;
  readonly view: HomeView;
  readonly nowMs: number;
  readonly call?: VoiceSessionCall | null;
}) {
  appAtomRegistry.set(voiceSessionAtom, {
    thread: { environmentId: input.settings.environmentId, threadId: ThreadId.make(uuidv4()) },
    projectId: input.settings.projectId,
    threadCreated: false,
    peer: input.peer,
    peerName: input.peerName,
    call: input.call ?? null,
    muted: false,
    speaker: false,
    liveAtMs: null,
    ...startHomeUpdateCursor(input.view, input.nowMs),
  });
}

export function endVoiceSession() {
  appAtomRegistry.set(voiceSessionAtom, null);
}

export function toggleVoiceMuted() {
  const session = appAtomRegistry.get(voiceSessionAtom);
  if (session !== null)
    appAtomRegistry.set(voiceSessionAtom, { ...session, muted: !session.muted });
}

export function setVoiceMuted(muted: boolean) {
  const session = appAtomRegistry.get(voiceSessionAtom);
  if (session !== null && session.muted !== muted)
    appAtomRegistry.set(voiceSessionAtom, { ...session, muted });
}

export function markVoiceLive(nowMs: number) {
  const session = appAtomRegistry.get(voiceSessionAtom);
  if (session !== null && session.liveAtMs === null)
    appAtomRegistry.set(voiceSessionAtom, { ...session, liveAtMs: nowMs });
}

export function toggleVoiceSpeaker() {
  const session = appAtomRegistry.get(voiceSessionAtom);
  if (session !== null)
    appAtomRegistry.set(voiceSessionAtom, { ...session, speaker: !session.speaker });
}

export async function sendVoiceMessage(
  thread: ScopedThreadRef,
  settings: VoiceModeSettings,
  text: string,
  messageId?: string,
) {
  const session = appAtomRegistry.get(voiceSessionAtom);
  const own = session !== null && sameThread(session.thread, thread) ? session : null;
  // Claimed before the write, so a line sent meanwhile can't create the thread a second time.
  const creation = markThreadCreated(thread, true)
    ? ({
        projectId: settings.projectId,
        workspaceMode: "local",
        branch: null,
        worktreePath: null,
      } as const)
    : null;
  const metadata = makeQueuedMessageMetadata();
  const modelSelection = voiceTurnSelection(
    settings.modelSelection,
    voiceInstanceEnabled(
      appAtomRegistry.get(serverEnvironment.configValueAtom(thread.environmentId)),
      settings.projectId,
    ),
    settings.thinking,
  );
  voiceLog(`[voice] turn on ${modelSelection.instanceId}/${modelSelection.model}`);
  try {
    await enqueueThreadOutboxMessage({
      ...thread,
      messageId: MessageId.make(messageId ?? metadata.messageId),
      commandId: CommandId.make(metadata.commandId),
      text: creation === null || own === null ? text : withPeerBrief(own, text),
      attachments: [],
      modelSelection,
      // Home's MCP access check refuses senders in a narrower mode; the project's deny list keeps tools narrow.
      runtimeMode: "full-access",
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      ...(creation === null ? {} : { creation }),
      createdAt: metadata.createdAt,
    });
  } catch (error) {
    if (creation !== null) markThreadCreated(thread, false);
    throw error;
  }
}

function markThreadCreated(thread: ScopedThreadRef, created: boolean): boolean {
  const session = appAtomRegistry.get(voiceSessionAtom);
  if (
    session === null ||
    !sameThread(session.thread, thread) ||
    session.threadCreated === created
  ) {
    return false;
  }
  appAtomRegistry.set(voiceSessionAtom, { ...session, threadCreated: created });
  return true;
}

function withPeerBrief(session: VoiceSession, text: string): string {
  if (session.call !== null) return withCallBrief(session.call, text);
  return isHomeThreadId(session.peer.threadId) ? text : withCallBackBrief(session.peerName, text);
}

export function takePeerUpdates(thread: ScopedThreadRef, view: HomeView): ReadonlyArray<string> {
  const session = appAtomRegistry.get(voiceSessionAtom);
  if (session === null || !sameThread(session.thread, thread) || !session.threadCreated) {
    return [];
  }
  const { updates, cursor } = diffHomeUpdates(view, session);
  if (cursor === session) return [];
  // Advance before returning so a re-render while the outbox writes cannot send the same update.
  appAtomRegistry.set(voiceSessionAtom, { ...session, ...cursor });
  return updates.map((update) => renderPeerUpdate(update, session.peerName));
}

export function sendPeerNews(thread: ScopedThreadRef, text: string) {
  const metadata = makeQueuedMessageMetadata();
  return enqueueThreadOutboxMessage({
    ...thread,
    messageId: MessageId.make(metadata.messageId),
    commandId: CommandId.make(metadata.commandId),
    text,
    attachments: [],
    dispatchMode: "queue",
    createdAt: metadata.createdAt,
  });
}

const dispatchOrchestrationCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "home-voice:dispatch",
  tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
});

export async function stopVoiceRun(thread: ScopedThreadRef, runId: string, queued: boolean) {
  const command = {
    commandId: CommandId.make(makeQueuedMessageMetadata().commandId),
    threadId: thread.threadId,
    runId: RunId.make(runId),
  };
  const result = await runAtomCommand(
    appAtomRegistry,
    dispatchOrchestrationCommand,
    {
      environmentId: thread.environmentId,
      input: queued
        ? { type: "queued-run.cancel", ...command }
        : { type: "run.interrupt", ...command },
    },
    { reportFailure: false },
  );
  if (result._tag !== "Success") throw squashAtomCommandFailure(result);
}

const taggingThreads = new Set<string>();

export function ensureVoiceTag(shell: EnvironmentThreadShell) {
  if (shell.source.tags?.includes(VOICE_THREAD_TAG) === true) return;
  const key = scopedThreadKey(shell.environmentId, shell.id);
  if (taggingThreads.has(key)) return;
  taggingThreads.add(key);
  const metadata = makeQueuedMessageMetadata();
  void runAtomCommand(appAtomRegistry, dispatchOrchestrationCommand, {
    environmentId: shell.environmentId,
    input: {
      type: "thread.tag.set",
      commandId: CommandId.make(metadata.commandId),
      threadId: shell.id,
      tag: VOICE_THREAD_TAG,
      tagged: true,
    },
  }).finally(() => taggingThreads.delete(key));
}
