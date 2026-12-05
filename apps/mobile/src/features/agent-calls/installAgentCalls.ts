import { AgentCallId, ThreadId } from "@t3tools/contracts";

import { voiceEngine } from "../../../modules/t3-voice-mode";
import { voipCalls, type VoipCallEvent, type VoipCalls } from "../../../modules/t3-voip-call";
import { runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { hasDirectApnsDevice, setDirectApnsVoip } from "../agent-awareness/directApnsRegistration";
import { devSimulatorPushToken } from "../agent-awareness/devSimulatorPushToken";
import { refreshAgentAwarenessRegistration } from "../agent-awareness/remoteRegistration";
import { openHomeVoiceCall, VOICE_CALL_LINK_WAIT_MS } from "../home-voice/homeVoiceCall";
import { voiceLog } from "../home-voice/voiceDiagnostics";
import { isVoiceEngineAvailable, voiceEngineConfig } from "../home-voice/voiceEngine";
import { prepareVoice } from "../home-voice/voicePrepare";
import {
  endVoiceSession,
  markVoiceLive,
  setVoiceMuted,
  voiceSessionAtom,
  type VoiceSession,
} from "../home-voice/voiceSession";
import {
  agentCallsSettingAtom,
  storedVoiceSettingsLoaded,
  voiceEngineSettingsAtom,
} from "../home-voice/voiceSettings";
import {
  createAgentCallController,
  type AgentCallController,
  type AgentCallPorts,
} from "./agentCallController";
import { agentCallServer } from "./agentCallServer";

const sessionFor = (callId: string): VoiceSession | null => {
  const session = appAtomRegistry.get(voiceSessionAtom);
  return session?.call?.callId === callId ? session : null;
};

const voice: AgentCallPorts["voice"] = {
  prepare: () => {
    const engine = voiceEngine;
    if (engine === null || !isVoiceEngineAvailable()) return;
    void storedVoiceSettingsLoaded.then(() => {
      const { voiceId, tuning } = appAtomRegistry.get(voiceEngineSettingsAtom);
      return prepareVoice(engine, voiceEngineConfig(voiceId, tuning), voiceLog, Date.now);
    });
  },
  busy: (callId) => {
    const session = appAtomRegistry.get(voiceSessionAtom);
    return session !== null && session.call?.callId !== callId;
  },
  start: async (call, brief) => {
    const started = await openHomeVoiceCall({
      waitMs: VOICE_CALL_LINK_WAIT_MS,
      call: {
        callId: AgentCallId.make(call.callId),
        callerName: brief.callerName,
        callerThreadId: ThreadId.make(brief.callerThreadId),
        reason: brief.reason,
        opener: brief.opener,
      },
    });
    // A typed session has no voice to load; it is live once open.
    if (started && !isVoiceEngineAvailable()) markVoiceLive(Date.now());
    return started;
  },
  end: (callId) => {
    if (sessionFor(callId) !== null) endVoiceSession();
  },
  setMuted: (callId, muted) => {
    if (sessionFor(callId) !== null) setVoiceMuted(muted);
  },
};

function followSessions(controller: AgentCallController): () => void {
  let previous = appAtomRegistry.get(voiceSessionAtom);
  return appAtomRegistry.subscribe(voiceSessionAtom, (session) => {
    const before = previous;
    previous = session;
    const call = session?.call ?? null;
    if (before?.call && before.call.callId !== call?.callId) {
      controller.sessionEnded(before.call.callId);
    }
    if (session === null || call === null) return;
    if (session.liveAtMs !== null) controller.sessionLive(call.callId, session.thread.threadId);
    if (before?.muted !== session.muted) controller.sessionMuted(call.callId, session.muted);
  });
}

/** Servers ring the phone on its VoIP token, which they get only while agent calls are on. */
function followVoipToken(native: VoipCalls) {
  let token: string | null = null;
  let setting: boolean | undefined;
  let loaded = false;
  let askedForDevice = false;
  const sync = () => {
    if (!loaded) return;
    void setDirectApnsVoip(
      setting === undefined
        ? { kind: "neverOn" }
        : setting
          ? { kind: "on", token }
          : { kind: "off" },
    );
    if (setting === true && !askedForDevice && !hasDirectApnsDevice()) {
      askedForDevice = true;
      runtime.runPromise(refreshAgentAwarenessRegistration()).catch((error: unknown) => {
        voiceLog(`[agent-call] device registration failed: ${String(error)}`);
      });
    }
  };
  let stopSetting: (() => void) | null = null;
  void Promise.all([storedVoiceSettingsLoaded, native.currentVoipToken()]).then(([, current]) => {
    token = token ?? current ?? devSimulatorPushToken("voip");
    loaded = true;
    stopSetting = appAtomRegistry.subscribe(
      agentCallsSettingAtom,
      (next) => {
        setting = next;
        sync();
      },
      { immediate: true },
    );
  });
  return {
    tokenChanged(next: string | null) {
      token = next ?? devSimulatorPushToken("voip");
      sync();
    },
    dispose: () => stopSetting?.(),
  };
}

/** Started once at boot: a VoIP push can launch the app with no screen showing. */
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
      case "startCallFromRecents":
        voiceLog(`[agent-call] call-back to ${event.threadId} from Recents`);
        void openHomeVoiceCall({ waitMs: VOICE_CALL_LINK_WAIT_MS });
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
