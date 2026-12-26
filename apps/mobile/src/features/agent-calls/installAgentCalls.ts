import { AgentCallId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { voipCalls, type VoipCallEvent, type VoipCalls } from "../../../modules/t3-voip-call";
import { runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  hasDirectApnsDevice,
  setDirectApnsVoip,
  type DirectVoip,
} from "../agent-awareness/directApnsRegistration";
import { refreshAgentAwarenessRegistration } from "../agent-awareness/remoteRegistration";
import { openVoiceCall, VOICE_CALL_LINK_WAIT_MS } from "../home-voice/homeVoiceCall";
import { setCallAudio } from "../home-voice/useVoiceSpeech";
import { voiceLog } from "../home-voice/voiceDiagnostics";
import { prepareVoiceOnce, VOICE_SUPPORT } from "../home-voice/voiceEngine";
import {
  endVoiceSession,
  isOnAgentCall,
  updateVoiceSession,
  voiceSessionAtom,
} from "../home-voice/voiceSession";
import {
  agentCallsSettingAtom,
  storedVoiceSettingsLoaded,
  voiceIdAtom,
} from "../home-voice/voiceSettings";
import {
  createAgentCallController,
  type AgentCallController,
  type AgentCallPorts,
} from "./agentCallController";
import { agentCallServer } from "./agentCallServer";

const voice: AgentCallPorts["voice"] = {
  prepare: () =>
    void storedVoiceSettingsLoaded.then(() => prepareVoiceOnce(appAtomRegistry.get(voiceIdAtom))),
  otherSessionLive: (callId) =>
    appAtomRegistry.get(voiceSessionAtom) !== null && !isOnAgentCall(callId),
  start: (call, { callerThreadId, callerName, reason, opener }, wanted) =>
    openVoiceCall({
      peer: {
        environmentId: EnvironmentId.make(call.environmentId),
        threadId: callerThreadId,
      },
      waitMs: VOICE_CALL_LINK_WAIT_MS,
      agentCall: { callId: AgentCallId.make(call.callId), callerName, reason, opener },
      wanted,
    }),
  audio: setCallAudio,
  end: (callId) => {
    if (isOnAgentCall(callId)) endVoiceSession();
  },
  setMuted: (callId, muted) => {
    if (isOnAgentCall(callId)) updateVoiceSession(() => ({ muted }));
  },
};

function followSessions(controller: AgentCallController): () => void {
  let previous = appAtomRegistry.get(voiceSessionAtom);
  return appAtomRegistry.subscribe(voiceSessionAtom, (session) => {
    const before = previous;
    previous = session;
    const callId = session?.call?.callId;
    if (before?.call && before.call.callId !== callId) {
      controller.sessionEnded(before.call.callId);
    }
    if (session === null || callId === undefined) return;
    if (session.liveAtMs !== null) controller.sessionLive(callId, session.thread.threadId);
    if (before?.muted !== session.muted) controller.sessionMuted(callId, session.muted);
  });
}

function directVoip(token: string | null): DirectVoip {
  const setting = appAtomRegistry.get(agentCallsSettingAtom);
  if (setting === undefined) return { kind: "neverOn" };
  return setting && VOICE_SUPPORT === "available" ? { kind: "on", token } : { kind: "off" };
}

function followVoipToken(native: VoipCalls) {
  let token: string | null = null;
  let stopSetting: (() => void) | null = null;
  let askedForDevice = false;
  const sync = () => {
    if (stopSetting === null) return;
    const voip = directVoip(token);
    void setDirectApnsVoip(voip);
    if (voip.kind !== "on" || askedForDevice || hasDirectApnsDevice()) return;
    askedForDevice = true;
    runtime.runPromise(refreshAgentAwarenessRegistration()).catch((error: unknown) => {
      voiceLog(`[agent-call] device registration failed: ${String(error)}`);
    });
  };
  void Promise.all([storedVoiceSettingsLoaded, native.currentVoipToken()]).then(([, current]) => {
    token ??= current;
    stopSetting = appAtomRegistry.subscribe(agentCallsSettingAtom, sync);
    sync();
  });
  return {
    tokenChanged(next: string | null) {
      token = next;
      sync();
    },
    dispose: () => stopSetting?.(),
  };
}

export function installAgentCalls(): () => void {
  const native = voipCalls;
  if (native === null) return () => {};
  const controller = createAgentCallController({
    native,
    server: agentCallServer,
    voice,
    log: voiceLog,
  });
  const voip = followVoipToken(native);
  const route = (event: VoipCallEvent) => {
    switch (event.type) {
      case "voipToken":
        return voip.tokenChanged(event.token);
      case "voipTokenInvalidated":
        return voip.tokenChanged(null);
      case "startHomeVoiceCall":
        void openVoiceCall({ waitMs: VOICE_CALL_LINK_WAIT_MS });
        return;
      case "startCallFromRecents":
        voiceLog(`[agent-call] call-back to ${event.threadId} from Recents`);
        void openVoiceCall({
          peer: { threadId: ThreadId.make(event.threadId) },
          waitMs: VOICE_CALL_LINK_WAIT_MS,
        });
        return;
      default:
        return controller.handle(event);
    }
  };
  let disposed = false;
  let listener: { remove: () => void } | null = null;
  void native.pendingEvents().then((events) => {
    if (disposed) return;
    for (const event of events) route(event);
    listener = native.addListener(route);
  });
  const stopSessions = followSessions(controller);
  return () => {
    disposed = true;
    listener?.remove();
    stopSessions();
    voip.dispose();
  };
}
