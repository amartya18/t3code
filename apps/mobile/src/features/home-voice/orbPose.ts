import type { CallPhase } from "./callPhase";
import type { TranscriptLine } from "./voiceTranscript";

export interface OrbPose {
  readonly orbScale: number;
  readonly orbOpacity: number;
  readonly orbTone: "neutral" | "grey";
  readonly ringRestOpacity: number;
  /** Off while the agent's audio could echo into the mic. */
  readonly ringFollowsMic: boolean;
  readonly swellDepth: number;
  readonly thinkingArc: boolean;
}

const AT_REST: OrbPose = {
  orbScale: 1,
  orbOpacity: 0.75,
  orbTone: "neutral",
  ringRestOpacity: 0,
  ringFollowsMic: true,
  swellDepth: 0,
  thinkingArc: false,
};

const RECEDED = { ...AT_REST, orbScale: 0.85, orbOpacity: 0.6, ringRestOpacity: 0.85 };

export function orbPose(
  phase: CallPhase,
  call: { readonly muted: boolean; readonly offline: boolean },
): OrbPose {
  const pose = phasePose(phase);
  if (call.offline) {
    return { ...pose, orbOpacity: 0.4, orbTone: "grey", swellDepth: 0, thinkingArc: false };
  }
  return call.muted ? { ...pose, ringRestOpacity: 0, ringFollowsMic: false } : pose;
}

function phasePose(phase: CallPhase): OrbPose {
  switch (phase) {
    case "starting":
      return { ...AT_REST, orbScale: 0.92, orbOpacity: 0.3, ringFollowsMic: false };
    case "listening":
      return AT_REST;
    case "hearing":
      return RECEDED;
    case "ducked":
      return { ...RECEDED, swellDepth: 0.012 };
    case "thinking":
      return { ...AT_REST, orbOpacity: 0.45, thinkingArc: true };
    case "speaking":
      return { ...AT_REST, orbOpacity: 1, ringFollowsMic: false, swellDepth: 0.03 };
    case "ending":
      return { ...AT_REST, orbScale: 0.6, orbOpacity: 0, ringFollowsMic: false };
  }
}

export interface CallCaption {
  readonly kind: "user" | "agent";
  readonly text: string;
  readonly unheard: string;
}

const CAPTION_CHARS = 140;

export function callCaption(
  lines: ReadonlyArray<TranscriptLine>,
  phase: CallPhase,
): CallCaption | null {
  if (phase === "hearing") return null;
  const line = lines.findLast(
    (candidate): candidate is Extract<TranscriptLine, { kind: "agent" | "user" }> =>
      candidate.kind === "agent" || candidate.kind === "user",
  );
  if (line === undefined || line.text === "") return null;
  return {
    kind: line.kind,
    text: captionTail(line.text),
    unheard: line.kind === "agent" ? line.unheard : "",
  };
}

export function captionTail(text: string, chars = CAPTION_CHARS): string {
  if (text.length <= chars) return text;
  const from = text.indexOf(" ", text.length - chars);
  return from === -1 ? text : `…${text.slice(from + 1)}`;
}
