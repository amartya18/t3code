import { requireOptionalNativeModule, type EventSubscription } from "expo";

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
  /** Taken at `start()`, which must then wait for the agent call's `audioActivated`. */
  readonly callKitOwnsAudioSession: boolean;
}

export interface VoiceModelStatus {
  /** Builds from before December 2026 also say `partial`. */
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
  readonly vad: { readonly speaking: boolean; readonly atMs: number };
  /**
   * The mic's raw RMS for each ~32 ms window from `atMs`, unsmoothed and unfiltered, sent in bursts
   * as tap buffers arrive. A single 0 means the mic muted, stopped or was interrupted.
   */
  readonly micLevel: { readonly level: number; readonly atMs: number };
  readonly playback: { readonly id: string; readonly state: "started" | "finished" | "stopped" };
  readonly models: {
    readonly state: "downloading" | "ready" | "failed";
    readonly part: VoiceModelPart | null;
    readonly fraction: number;
  };
  readonly route: { readonly output: string };
  readonly interruption: { readonly phase: "began" | "ended" };
  readonly error: { readonly code: string; readonly message: string };
}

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
  prepare(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  setMuted(muted: boolean): void;
  /**
   * The built-in speaker instead of the earpiece; `start()` goes back to the earpiece. On an agent
   * call `start()` keeps the choice, and from then on iOS may move the sound: follow `route`.
   */
  setSpeaker(on: boolean): void;
  /** Plays a local sound file through the running call's output; resolves once it has played. */
  playChime(fileUri: string): Promise<void>;
  setVocabulary(terms: ReadonlyArray<VoiceVocabularyTerm>): Promise<void>;
  transcribe(fromMs: number, toMs: number): Promise<{ readonly text: string }>;
  turnScore(fromMs: number, toMs: number): Promise<{ readonly probability: number }>;
  speak(item: SpeechItem): Promise<void>;
  duck(level: number): void;
  stopSpeech(fadeMs: number): void;
  /**
   * Records the mic audio the models hear to a FLAC file until `stop()`, with gaps filled by
   * silence. Resolves with when its first sample was heard, in Unix ms.
   */
  startRecording(fileUri: string): Promise<number>;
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
  startRecording: (fileUri) => native.startRecording(fileUri),
  addListener: (event, listener) => native.addListener(event, listener),
};
