import { requireOptionalNativeModule, type EventSubscription } from "expo";

/** `aec` and `callKitOwnsAudioSession` apply on the next `start()`; the rest at once. */
export interface VoiceEngineConfig {
  readonly vad: {
    readonly threshold: number;
    readonly minSpeechMs: number;
    readonly minSilenceMs: number;
  };
  readonly tts: {
    readonly voiceId: string;
    readonly speed: number;
  };
  readonly aec: { readonly enabled: boolean };
  readonly logStages: boolean;
  /**
   * For an agent call: the engine leaves the audio session's category and activation to CallKit,
   * and starts only after the call's `audioActivated`.
   */
  readonly callKitOwnsAudioSession?: boolean;
}

export interface VoiceModelStatus {
  readonly state: "missing" | "partial" | "ready";
  readonly bytesOnDisk: number;
}

export interface SpeechItem {
  readonly id: string;
  readonly text: string;
}

export type VoiceModelPart = "vad" | "asr" | "turn" | "tts";

/**
 * Times are milliseconds on the engine's own monotonic clock; `transcribe` and `turnScore` take
 * them back. Every `speak` item ends with exactly one `finished` or `stopped` playback event.
 */
export interface VoiceEngineEvents {
  /** `atMs` is when the speech really started or ended, not when the hold rule confirmed it. */
  readonly vad: {
    readonly speaking: boolean;
    readonly probability: number;
    readonly level: number;
    readonly atMs: number;
  };
  /**
   * The mic's raw RMS for each ~32 ms window from `atMs`, unsmoothed and unfiltered, sent in bursts
   * as tap buffers arrive. A single 0 means the mic muted, stopped or was interrupted.
   */
  readonly micLevel: { readonly level: number; readonly atMs: number };
  readonly playback: { readonly id: string; readonly state: "started" | "finished" | "stopped" };
  /** FluidAudio reports download progress per model as a fraction, never in bytes. */
  readonly models: {
    readonly state: "downloading" | "ready" | "failed";
    readonly part: VoiceModelPart | null;
    readonly fraction: number;
    readonly bytesOnDisk: number;
  };
  readonly route: { readonly output: string };
  readonly interruption: { readonly phase: "began" | "ended" };
  readonly stage: { readonly name: string; readonly atMs: number };
  readonly error: { readonly code: string; readonly message: string };
}

/** A word Parakeet should favour; `aliases` are how it is heard, `minSimilarity` (0–1) how close a heard word must be. */
export interface VoiceVocabularyTerm {
  readonly text: string;
  readonly aliases?: ReadonlyArray<string>;
  readonly minSimilarity?: number;
}

export interface VoiceEngine {
  configure(config: VoiceEngineConfig): Promise<void>;
  modelStatus(): Promise<VoiceModelStatus>;
  downloadModels(): Promise<void>;
  deleteModels(): Promise<void>;
  /**
   * Loads the models `start()` loads, without the mic or the audio session. `loadMs` is each
   * model's time from the load's start; empty when the models aren't downloaded or the engine runs.
   */
  prepare(): Promise<{ readonly loadMs: Partial<Record<VoiceModelPart, number>> }>;
  start(): Promise<void>;
  stop(): Promise<void>;
  setMuted(muted: boolean): void;
  /** The built-in speaker instead of the earpiece; `start()` goes back to the earpiece. */
  setSpeaker(on: boolean): void;
  /** Plays a local sound file through the running call's output; resolves once it has played. */
  playChime(fileUri: string): Promise<void>;
  /** Replaces the previous list. */
  setVocabulary(terms: ReadonlyArray<VoiceVocabularyTerm>): Promise<void>;
  /** Parakeet TDT 0.6B v3 on the mic audio between two engine times, from the recent-audio buffer. */
  transcribe(
    fromMs: number,
    toMs: number,
  ): Promise<{
    readonly text: string;
    /** Words the vocabulary swapped in, in order; builds before it existed leave it out. */
    readonly replaced?: ReadonlyArray<{ readonly from: string; readonly to: string }>;
  }>;
  /** Smart Turn v3: how likely the speech between two engine times is a finished turn, 0 to 1. */
  turnScore(fromMs: number, toMs: number): Promise<{ readonly probability: number }>;
  speak(item: SpeechItem): Promise<void>;
  duck(level: number): void;
  stopSpeech(fadeMs: number): void;
  /**
   * Records the mic audio the models hear to a FLAC file until `stop()`, with gaps filled by
   * silence. Resolves with when its first sample was heard, in Unix ms. Missing on older builds.
   */
  startRecording?(fileUri: string): Promise<number>;
  addListener<K extends keyof VoiceEngineEvents>(
    event: K,
    listener: (event: VoiceEngineEvents[K]) => void,
  ): EventSubscription;
}

interface NativeVoiceMode extends Omit<VoiceEngine, "speak" | "stopSpeech"> {
  speak(id: string, text: string, seq: number): Promise<void>;
  stopSpeech(fadeMs: number, seq: number): void;
}

const native = requireOptionalNativeModule<NativeVoiceMode>("T3VoiceMode");

// One counter orders speak and stopSpeech as JS called them; native drops items older than a stop.
let seq = 0;

const startRecording = native?.startRecording?.bind(native);

/** Null on builds without the native module, and on Android. */
export const voiceEngine: VoiceEngine | null = native && {
  configure: (config) => native.configure(config),
  modelStatus: () => native.modelStatus(),
  downloadModels: () => native.downloadModels(),
  deleteModels: () => native.deleteModels(),
  prepare: () => native.prepare(),
  start: () => native.start(),
  stop: () => native.stop(),
  setMuted: (muted) => native.setMuted(muted),
  setSpeaker: (on) => native.setSpeaker(on),
  playChime: (fileUri) => native.playChime(fileUri),
  setVocabulary: (terms) => native.setVocabulary(terms),
  transcribe: (fromMs, toMs) => native.transcribe(fromMs, toMs),
  turnScore: (fromMs, toMs) => native.turnScore(fromMs, toMs),
  speak: (item) => native.speak(item.id, item.text, ++seq),
  duck: (level) => native.duck(level),
  stopSpeech: (fadeMs) => native.stopSpeech(fadeMs, ++seq),
  ...(startRecording && { startRecording }),
  addListener: (event, listener) => native.addListener(event, listener),
};
