import type { VoiceSpeechState, VoiceSpeechStep } from "./voiceSpeech";

export function andThen(
  step: VoiceSpeechStep,
  next: (state: VoiceSpeechState) => VoiceSpeechStep,
): VoiceSpeechStep {
  const after = next(step.state);
  return { state: after.state, effects: [...step.effects, ...after.effects] };
}

export function stay(state: VoiceSpeechState): VoiceSpeechStep {
  return { state, effects: [] };
}
