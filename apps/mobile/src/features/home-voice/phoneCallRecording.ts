import { uploadVoiceCallRecording } from "@t3tools/client-runtime/voice-input";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Directory, File, Paths } from "expo-file-system";

import type { VoiceEngine } from "../../../modules/t3-voice-mode";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSession } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import { withCallRecording, type CallRecordingFiles } from "./callRecording";
import { voiceDevLog } from "./voiceLogUpload";

/** Dev builds: records the call and uploads it to the voice thread's environment at hang-up. */
export function recordCallOnPhone(engine: VoiceEngine, thread: ScopedThreadRef): VoiceEngine {
  return withCallRecording(engine, {
    callId: thread.threadId,
    files: phoneFiles,
    upload: async (recording, flac) => {
      const prepared = Option.getOrNull(
        appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(thread.environmentId)),
      );
      if (prepared === null) throw new Error("not connected");
      await runSpeech(
        uploadVoiceCallRecording(prepared, recording.callId, recording.startedAtMs, flac),
      );
    },
    log: voiceDevLog,
  });
}

const Sidecar = Schema.fromJsonString(
  Schema.Struct({ callId: Schema.String, startedAtMs: Schema.Number }),
);
const decodeSidecar = Schema.decodeUnknownOption(Sidecar);
const encodeSidecar = Schema.encodeSync(Sidecar);

const sidecarOf = (fileUri: string) => new File(fileUri.replace(/\.flac$/, ".json"));

function recordingsDirectory() {
  const directory = new Directory(Paths.document, "voice-recordings");
  directory.create({ intermediates: true, idempotent: true });
  return directory;
}

const phoneFiles: CallRecordingFiles = {
  // Named by start time so a plain sort lists the oldest first.
  create: async (callId) => new File(recordingsDirectory(), `${Date.now()}-${callId}.flac`).uri,
  saveSidecar: async (fileUri, recording) => {
    const sidecar = sidecarOf(fileUri);
    sidecar.create({ overwrite: true });
    sidecar.write(encodeSidecar(recording));
  },
  list: async () => {
    const flacs = recordingsDirectory()
      .list()
      .filter((entry) => entry instanceof File && entry.name.endsWith(".flac"))
      .map((entry) => entry.uri)
      .sort();
    return Promise.all(
      flacs.map(async (fileUri) => {
        const sidecar = sidecarOf(fileUri);
        const recording = sidecar.exists
          ? Option.getOrNull(decodeSidecar(await sidecar.text()))
          : null;
        return { fileUri, recording };
      }),
    );
  },
  read: (fileUri) => new File(fileUri).bytes(),
  remove: async (fileUri) => {
    for (const file of [new File(fileUri), sidecarOf(fileUri)]) {
      if (file.exists) file.delete();
    }
  },
};
