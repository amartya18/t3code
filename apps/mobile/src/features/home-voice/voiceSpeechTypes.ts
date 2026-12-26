import type { OrchestrationV2RunStatus } from "@t3tools/contracts/orchestrationV2";

import type { VoiceModelPart } from "../../../modules/t3-voice-mode";
import type { SegmentVerdict } from "./noiseFloor";
import type { VoiceChime } from "./voiceChime";

export interface TurnConfig {
  readonly vad: { readonly minSpeechMs: number; readonly minSilenceMs: number };
  readonly unfinishedWaitMs: number;
  readonly sendScore: number;
}

interface Speech {
  readonly startMs: number;
  readonly cutMs: number;
}

export type Paused = Speech & {
  readonly kind: "paused";
  readonly endMs: number;
  readonly endedAtMs: number;
  readonly scoresAsked: number;
  readonly scoringToMs: number | null;
};

export type Mic =
  | { readonly kind: "idle" }
  | { readonly kind: "muted" }
  | (Speech & { readonly kind: "speaking" })
  | Paused;

export interface Heard {
  readonly text: string;
  readonly messageId: string;
}

export interface Piece {
  readonly fromMs: number;
  readonly heard: Heard | null;
}

export interface VadEvent {
  readonly type: "vad";
  readonly speaking: boolean;
  readonly speechMs: number;
  readonly atMs: number;
}

export interface Interrupt {
  readonly over: "reply" | "thinking";
  readonly started: VadEvent;
  readonly latest: VadEvent;
  readonly heardBeforeSegment: string;
  readonly probeToMs: number | null;
  readonly heard: string;
  readonly ask: { readonly id: string; readonly heard: string; readonly atMs: number } | null;
  readonly passed: string | null;
}

export interface LateAsk {
  readonly id: string;
  readonly interrupt: Interrupt;
}

export interface Line {
  readonly text: string;
  readonly messageId: string;
}

export type Pending = Line & { readonly kind: "sent" | "recalled" };

export interface Stop {
  readonly messageId: string;
  readonly askedIn: OrchestrationV2RunStatus | null;
}

export interface SpeechItem {
  readonly id: string;
  readonly text: string;
}

export type ReplyPlayback =
  | {
      readonly kind: "playing";
      readonly queued: number;
      readonly started: number;
      readonly played: number;
      readonly complete: boolean;
    }
  | { readonly kind: "whole" }
  | { readonly kind: "cut"; readonly heard: number; readonly reported: boolean };

export type VoiceEngineStatus =
  | { readonly kind: "downloading"; readonly fraction: number }
  | {
      readonly kind:
        | "checking"
        | "downloadFailed"
        | "starting"
        | "listening"
        | "interrupted"
        | "suspended"
        | "micDenied"
        | "failed";
    };

export interface AgentReply {
  readonly id: string;
  readonly text: string;
  readonly streaming: boolean;
  readonly runId: string | null;
}

export interface VoiceRun {
  readonly id: string;
  readonly userMessageId: string;
  readonly status: OrchestrationV2RunStatus;
  readonly tools: ReadonlyArray<string>;
  readonly held: ReadonlyArray<string>;
}

type Link =
  | { readonly kind: "online" | "saidLost" | "returned" }
  | { readonly kind: "lost"; readonly atMs: number };

export interface VoiceSpeechState {
  readonly engine: VoiceEngineStatus;
  readonly link: Link;
  readonly gate: boolean;
  readonly mic: Mic;
  readonly pieces: ReadonlyArray<Piece>;
  readonly interrupt: Interrupt | null;
  readonly late: LateAsk | null;
  readonly own: Line | null;
  readonly pending: Pending | null;
  readonly stopped: ReadonlyArray<Stop>;
  readonly runs: ReadonlyArray<VoiceRun>;
  readonly replies: ReadonlyArray<AgentReply>;
  readonly playback: ReadonlyMap<string, ReplyPlayback>;
  readonly opener: string | null;
  readonly queue: {
    readonly sent: ReadonlyArray<SpeechItem>;
    readonly waiting: ReadonlyArray<SpeechItem>;
    readonly stillSinceMs: number | null;
  };
  readonly asides: ReadonlyArray<string>;
  readonly news: ReadonlyArray<string>;
  readonly homeWorking: boolean;
  readonly homeTapAtMs: number | null;
  readonly homeTappedAtMs: number | null;
  readonly ended: boolean;
}

export type VoiceSpeechEvent =
  | { readonly type: "modelStatus"; readonly ready: boolean }
  | {
      readonly type: "models";
      readonly state: "downloading" | "ready" | "failed";
      readonly part: VoiceModelPart | null;
      readonly fraction: number;
    }
  | { readonly type: "started" }
  | { readonly type: "startFailed"; readonly code: string }
  | { readonly type: "retry" }
  | { readonly type: "interruption"; readonly phase: "began" | "ended" }
  | { readonly type: "callAudio"; readonly active: boolean }
  | { readonly type: "error"; readonly code: string; readonly message: string }
  | { readonly type: "connection"; readonly online: boolean; readonly atMs: number }
  | { readonly type: "gate"; readonly ready: boolean }
  | {
      readonly type: "gated";
      readonly id: string;
      readonly verdict: "stop" | "go" | null;
      readonly atMs: number;
    }
  | { readonly type: "news"; readonly text: string }
  | { readonly type: "home"; readonly working: boolean }
  | { readonly type: "muted"; readonly muted: boolean }
  | { readonly type: "tick"; readonly atMs: number }
  | VadEvent
  | {
      readonly type: "segment";
      readonly fromMs: number;
      readonly peak: number;
      readonly verdict: SegmentVerdict;
      readonly chimeEcho: boolean;
    }
  | { readonly type: "scored"; readonly toMs: number; readonly probability: number }
  | {
      readonly type: "transcribed";
      readonly fromMs: number;
      readonly text: string;
      readonly messageId: string;
    }
  | {
      readonly type: "probed";
      readonly speechMs: number;
      readonly toMs: number;
      readonly text: string;
      readonly atMs: number;
    }
  | {
      readonly type: "playback";
      readonly id: string;
      readonly state: "started" | "finished" | "stopped";
    }
  | { readonly type: "sent"; readonly ok: boolean; readonly messageId: string }
  | {
      readonly type: "thread";
      readonly replies: ReadonlyArray<AgentReply>;
      readonly userMessageIds: ReadonlySet<string>;
      readonly runs: ReadonlyArray<VoiceRun>;
    };

export type VoiceSpeechEffect =
  | { readonly type: "checkModels" | "download" | "start" | "stop" | "ready" | "hangUp" }
  | { readonly type: "setMuted"; readonly muted: boolean }
  | { readonly type: "scoreTurn" | "transcribe"; readonly fromMs: number; readonly toMs: number }
  | {
      readonly type: "probe";
      readonly fromMs: number;
      readonly toMs: number;
      readonly speechMs: number;
    }
  | {
      readonly type: "askGate";
      readonly id: string;
      readonly heard: string;
      readonly agentSaid: string;
      readonly endsCall: boolean;
      readonly fromMs: number;
    }
  | { readonly type: "send"; readonly text: string; readonly messageId: string }
  | { readonly type: "stopRun"; readonly runId: string; readonly queued: boolean }
  | { readonly type: "holdSends"; readonly held: boolean }
  | { readonly type: "news"; readonly text: string }
  | { readonly type: "speak"; readonly id: string; readonly text: string }
  | { readonly type: "stopSpeech"; readonly fadeMs: number }
  | { readonly type: "chime"; readonly sound: VoiceChime }
  | { readonly type: "duck"; readonly level: number };

export interface VoiceSpeechStep {
  readonly state: VoiceSpeechState;
  readonly effects: ReadonlyArray<VoiceSpeechEffect>;
}

export interface Call {
  readonly state: { -readonly [Key in keyof VoiceSpeechState]: VoiceSpeechState[Key] };
  readonly effects: Array<VoiceSpeechEffect>;
  readonly config: TurnConfig;
}
