import type {
  AgentCallAnswerResult,
  AgentCallDeviceEndReason,
  AgentCallEndReason,
  AgentCallStatus,
} from "@t3tools/contracts";

import type {
  VoipCall,
  VoipCallEvent,
  VoipCallRemoteEndReason,
  VoipCalls,
} from "../../../modules/t3-voip-call";

/** One call's place on this phone; `ended` absorbs every later event. */
export type AgentCallPhase =
  | "ringing"
  | "answering"
  /** The server gave this phone the call; CallKit has yet to activate the audio. */
  | "answered"
  /** The voice session is up and loading its voice. */
  | "starting"
  | "connected"
  | "ended";

export interface AgentCallBrief {
  readonly callerName: string;
  readonly callerThreadId: string;
  readonly reason: string;
  readonly opener: string;
}

export type AgentCallReport =
  | { readonly event: "connected"; readonly voiceThreadId: string }
  | { readonly event: "ended"; readonly endReason: AgentCallDeviceEndReason };

export interface AgentCallPorts {
  readonly native: Pick<
    VoipCalls,
    "fulfillAnswer" | "failAnswer" | "reportConnected" | "endCall" | "hangUp" | "setMuted"
  >;
  readonly server: {
    /** Brings up the connection to the call's server while the app runs in the background. */
    readonly wake: (call: VoipCall) => void;
    /** Rejects when the server can't be reached in time. */
    readonly answer: (call: VoipCall) => Promise<AgentCallAnswerResult>;
    readonly report: (call: VoipCall, report: AgentCallReport) => Promise<void>;
    readonly watch: (call: VoipCall, onStatus: (status: AgentCallStatus) => void) => () => void;
  };
  readonly voice: {
    readonly prepare: () => void;
    /** A voice session not for this call is live. */
    readonly busy: (callId: string) => boolean;
    /** False when no session started for the call. */
    readonly start: (call: VoipCall, brief: AgentCallBrief) => Promise<boolean>;
    readonly end: (callId: string) => void;
    readonly setMuted: (callId: string, muted: boolean) => void;
  };
  readonly log: (line: string) => void;
}

interface CallEntry {
  readonly call: VoipCall;
  readonly phase: AgentCallPhase;
  /** CallKit's mute, which the session follows. */
  readonly muted: boolean;
  readonly brief: AgentCallBrief | null;
}

const ENDED_KEPT = 32;

const REMOTE_END_REASONS: Record<AgentCallEndReason, VoipCallRemoteEndReason> = {
  completed: "answeredElsewhere",
  declined: "declinedElsewhere",
  missed: "unanswered",
  filtered: "unanswered",
  busy: "failed",
  cancelled: "remoteEnded",
  failed: "failed",
};

/** CallKit's reason for a call the server ended before this phone answered it. */
function remoteEndReason(status: AgentCallStatus): VoipCallRemoteEndReason | null {
  if (status.state === "connecting" || status.state === "connected") return "answeredElsewhere";
  if (status.state !== "ended") return null;
  return REMOTE_END_REASONS[status.endReason ?? "failed"];
}

const callOf = ({ callId, callerName, callerThreadId, environmentId, expiresAt }: VoipCall) => ({
  callId,
  callerName,
  callerThreadId,
  environmentId,
  expiresAt,
});

const answeredHere = (phase: AgentCallPhase) =>
  phase === "answered" || phase === "starting" || phase === "connected";

export function createAgentCallController(ports: AgentCallPorts) {
  const calls = new Map<string, CallEntry>();
  const watches = new Map<string, () => void>();

  const move = (callId: string, phase: AgentCallPhase, brief?: AgentCallBrief) => {
    const entry = calls.get(callId);
    if (entry === undefined) return;
    calls.set(callId, { ...entry, phase, brief: brief ?? entry.brief });
    if (phase === "connected" || phase === "ended") {
      watches.get(callId)?.();
      watches.delete(callId);
    }
    if (phase === "ended") forgetOldCalls();
  };

  const forgetOldCalls = () => {
    const ended = [...calls].filter(([, entry]) => entry.phase === "ended");
    for (const [callId] of ended.slice(0, Math.max(0, ended.length - ENDED_KEPT))) {
      calls.delete(callId);
    }
  };

  const report = (call: VoipCall, next: AgentCallReport) => {
    ports.server.report(call, next).catch((error: unknown) => {
      ports.log(`[agent-call] ${call.callId} ${next.event} report failed: ${String(error)}`);
    });
  };

  const endHere = (call: VoipCall, endReason: AgentCallDeviceEndReason) => {
    move(call.callId, "ended");
    report(call, { event: "ended", endReason });
    ports.voice.end(call.callId);
  };

  const ring = (call: VoipCall) => {
    calls.set(call.callId, { call, phase: "ringing", muted: false, brief: null });
    ports.server.wake(call);
    if (ports.voice.busy(call.callId)) {
      void ports.native.endCall(call.callId, "remoteEnded");
      endHere(call, "busy");
      return;
    }
    ports.voice.prepare();
    watches.set(
      call.callId,
      ports.server.watch(call, (status) => onServerStatus(call.callId, status)),
    );
  };

  const onServerStatus = (callId: string, status: AgentCallStatus) => {
    const entry = calls.get(callId);
    if (entry === undefined) return;
    if (entry.phase === "ringing" || entry.phase === "answering") {
      const reason = remoteEndReason(status);
      if (reason === null || (entry.phase === "answering" && status.state !== "ended")) return;
      ports.log(`[agent-call] ${callId} ended on the server (${status.endReason ?? status.state})`);
      void ports.native.endCall(callId, reason);
      move(callId, "ended");
      return;
    }
    if ((entry.phase === "answered" || entry.phase === "starting") && status.state === "ended") {
      ports.log(`[agent-call] ${callId} ended on the server before it connected`);
      void ports.native.endCall(callId, "failed");
      move(callId, "ended");
      ports.voice.end(callId);
    }
  };

  const answer = async (call: VoipCall) => {
    const result = await ports.server.answer(call).catch((error: unknown) => {
      ports.log(`[agent-call] ${call.callId} answer failed: ${String(error)}`);
      return null;
    });
    const entry = calls.get(call.callId);
    if (entry?.phase === "ended" && result?.kind === "ok") {
      report(call, { event: "ended", endReason: "failed" });
      return;
    }
    if (entry?.phase !== "answering") return;
    if (result?.kind !== "ok") {
      ports.log(
        `[agent-call] ${call.callId} could not be answered here (${result?.kind ?? "unreachable"})`,
      );
      void ports.native.failAnswer(call.callId);
      endHere(call, "failed");
      return;
    }
    const { callerName, callerThreadId, reason, opener } = result;
    move(call.callId, "answered", { callerName, callerThreadId, reason, opener });
    await ports.native.fulfillAnswer(call.callId);
  };

  const startSession = async (entry: CallEntry, brief: AgentCallBrief) => {
    move(entry.call.callId, "starting");
    if (await ports.voice.start(entry.call, brief)) return;
    if (calls.get(entry.call.callId)?.phase !== "starting") return;
    ports.log(`[agent-call] ${entry.call.callId} found no voice session to open`);
    void ports.native.endCall(entry.call.callId, "failed");
    endHere(entry.call, "failed");
  };

  const handle = (event: VoipCallEvent) => {
    switch (event.type) {
      case "incoming": {
        if (!calls.has(event.callId)) ring(callOf(event));
        return;
      }
      case "answerRequested": {
        if (!calls.has(event.callId)) ring(callOf(event));
        const entry = calls.get(event.callId);
        if (entry?.phase !== "ringing") return;
        move(event.callId, "answering");
        void answer(entry.call);
        return;
      }
      case "audioActivated": {
        const answered = [...calls.values()].find((entry) => entry.phase === "answered");
        if (answered?.brief) void startSession(answered, answered.brief);
        return;
      }
      case "muted": {
        const entry = calls.get(event.callId);
        if (entry === undefined || entry.phase === "ended") return;
        calls.set(event.callId, { ...entry, muted: event.muted });
        ports.voice.setMuted(event.callId, event.muted);
        return;
      }
      case "ended": {
        const entry = calls.get(event.callId);
        if (entry?.phase === "ended") return;
        const phase = entry?.phase ?? "ringing";
        const hungUpEarly =
          event.reason === "declined" && (phase === "answered" || phase === "starting");
        endHere(entry?.call ?? callOf(event), hungUpEarly ? "failed" : event.reason);
        return;
      }
      case "audioDeactivated":
      case "voipToken":
      case "voipTokenInvalidated":
      case "startCallFromRecents":
        return;
    }
  };

  return {
    handle,
    /** The call's voice can speak; CallKit and the server count it connected from here. */
    sessionLive(callId: string, voiceThreadId: string) {
      const entry = calls.get(callId);
      if (entry?.phase !== "starting") return;
      move(callId, "connected");
      void ports.native.reportConnected(callId);
      report(entry.call, { event: "connected", voiceThreadId });
    },
    /** The app hung up the call's session; CallKit then reports how it ended. */
    sessionEnded(callId: string) {
      const entry = calls.get(callId);
      if (entry !== undefined && answeredHere(entry.phase)) void ports.native.hangUp(callId);
    },
    sessionMuted(callId: string, muted: boolean) {
      const entry = calls.get(callId);
      if (entry !== undefined && answeredHere(entry.phase) && entry.muted !== muted) {
        void ports.native.setMuted(callId, muted);
      }
    },
  };
}

export type AgentCallController = ReturnType<typeof createAgentCallController>;
