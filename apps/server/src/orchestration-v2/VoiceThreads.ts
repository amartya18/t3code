import * as Context from "effect/Context";

export const VOICE_THREAD_TAG = "voice";

/** Ids of the threads known to be tagged as voice calls. */
export class VoiceThreads extends Context.Reference<Set<string>>(
  "t3/orchestration-v2/VoiceThreads",
  { defaultValue: () => new Set() },
) {}
