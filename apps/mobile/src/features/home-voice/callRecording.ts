import type { VoiceEngine } from "../../../modules/t3-voice-mode";

/** What the server needs besides the audio: whose call it is and when its first sample was heard. */
export interface CallRecording {
  readonly callId: string;
  readonly startedAtMs: number;
}

/** Recordings wait on the phone, a FLAC each with a sidecar, until the server has them. */
export interface CallRecordingFiles {
  /** A new FLAC path for the call; never one an earlier recording used. */
  readonly create: (callId: string) => Promise<string>;
  readonly saveSidecar: (fileUri: string, recording: CallRecording) => Promise<void>;
  /** Every FLAC on the phone, with null for one whose sidecar is missing. */
  readonly list: () => Promise<
    ReadonlyArray<{ readonly fileUri: string; readonly recording: CallRecording | null }>
  >;
  readonly read: (fileUri: string) => Promise<Uint8Array>;
  /** Deletes the FLAC and its sidecar. */
  readonly remove: (fileUri: string) => Promise<void>;
}

interface CallRecordingOptions {
  readonly callId: string;
  readonly files: CallRecordingFiles;
  readonly upload: (recording: CallRecording, flac: Uint8Array) => Promise<void>;
  readonly log: (line: string) => void;
}

const recordingNow = new Set<string>();
let uploading: Promise<void> = Promise.resolve();

/**
 * Records the call's mic from the engine's start to its stop, then uploads every recording the
 * phone holds. Builds without the native recorder get the engine back unchanged.
 */
export function withCallRecording(engine: VoiceEngine, options: CallRecordingOptions): VoiceEngine {
  const { startRecording } = engine;
  if (startRecording === undefined) {
    options.log("[voice] recording skipped: this build has no recorder");
    return engine;
  }
  let fileUri: string | null = null;

  const begin = async () => {
    try {
      const uri = await options.files.create(options.callId);
      recordingNow.add(uri);
      fileUri = uri;
      const startedAtMs = await startRecording(uri);
      await options.files.saveSidecar(uri, { callId: options.callId, startedAtMs });
      options.log(`[voice] recording ${options.callId}`);
    } catch (error) {
      options.log(`[voice] recording failed to start: ${String(error)}`);
    }
  };

  return {
    ...engine,
    start: async () => {
      if (fileUri === null) await begin();
      await engine.start();
    },
    // The next call's start waits on this stop, so the upload runs behind it.
    stop: async () => {
      await engine.stop();
      if (fileUri === null) return;
      recordingNow.delete(fileUri);
      uploading = uploading
        .then(() => uploadRecordings(options))
        .catch((error) => options.log(`[voice] recording upload failed: ${String(error)}`));
    },
  };
}

/** Uploads oldest first and stops at the first failure, so the rest wait for the next call. */
async function uploadRecordings({ files, upload, log }: CallRecordingOptions) {
  for (const { fileUri, recording } of await files.list()) {
    if (recordingNow.has(fileUri)) continue;
    if (recording === null) {
      await files.remove(fileUri);
      continue;
    }
    try {
      const flac = await files.read(fileUri);
      await upload(recording, flac);
      await files.remove(fileUri);
      log(
        `[voice] recording uploaded: ${recording.callId}, ${Math.round(flac.byteLength / 1024)} KB`,
      );
    } catch (error) {
      log(`[voice] recording upload failed, kept for the next call: ${String(error)}`);
      return;
    }
  }
}
