import { expect, it } from "vite-plus/test";

import type { VoiceEngine } from "../../../modules/t3-voice-mode";
import { withCallRecording, type CallRecording, type CallRecordingFiles } from "./callRecording";

function fakeEngine(startRecording?: (fileUri: string) => Promise<number>) {
  const calls: string[] = [];
  const engine = {
    start: async () => {
      calls.push("start");
    },
    stop: async () => {
      calls.push("stop");
    },
    ...(startRecording && {
      startRecording: (fileUri: string) => {
        calls.push(`record ${fileUri}`);
        return startRecording(fileUri);
      },
    }),
  } as unknown as VoiceEngine;
  return { engine, calls };
}

/** Recordings in memory; `removed` settles each time one leaves the phone. */
function fakeFiles() {
  const stored = new Map<string, CallRecording | null>();
  let created = 0;
  const removals: Array<(fileUri: string) => void> = [];
  const files: CallRecordingFiles = {
    create: async (callId) => {
      const fileUri = `file:///recordings/${++created}-${callId}.flac`;
      stored.set(fileUri, null);
      return fileUri;
    },
    saveSidecar: async (fileUri, recording) => {
      stored.set(fileUri, recording);
    },
    list: async () =>
      [...stored.keys()].sort().map((fileUri) => ({ fileUri, recording: stored.get(fileUri)! })),
    size: async () => 3 * 1024 * 1024,
    remove: async (fileUri) => {
      stored.delete(fileUri);
      removals.shift()?.(fileUri);
    },
  };
  const removed = () => new Promise<string>((resolve) => removals.push(resolve));
  return { files, stored, removed };
}

function call(
  engine: VoiceEngine,
  files: CallRecordingFiles,
  callId: string,
  upload: (recording: CallRecording, fileUri: string) => Promise<void>,
) {
  const lines: string[] = [];
  const waiting: Array<{ line: string; resolve: () => void }> = [];
  const recorded = withCallRecording(engine, {
    callId,
    files,
    upload,
    log: (line) => {
      lines.push(line);
      for (const waiter of waiting.filter((entry) => entry.line === line)) waiter.resolve();
    },
  });
  const logged = (line: string) => new Promise<void>((resolve) => waiting.push({ line, resolve }));
  return { recorded, lines, logged };
}

it("leaves the engine alone on a build without the recorder", async () => {
  const { engine, calls } = fakeEngine();
  const { files, stored } = fakeFiles();
  const uploads: CallRecording[] = [];
  const { recorded, lines } = call(engine, files, "call-1", async (recording) => {
    uploads.push(recording);
  });

  await recorded.start();
  await recorded.stop();

  expect(recorded).toBe(engine);
  expect(calls).toEqual(["start", "stop"]);
  expect(stored.size).toBe(0);
  expect(uploads).toEqual([]);
  expect(lines).toEqual(["[voice] recording skipped: this build has no recorder"]);
});

it("records from the engine's start and uploads at hang-up, then deletes the phone's copy", async () => {
  const { engine, calls } = fakeEngine(async () => 1_764_515_281_031);
  const { files, stored, removed } = fakeFiles();
  const uploads: Array<{ recording: CallRecording; fileUri: string }> = [];
  const { recorded, lines } = call(engine, files, "call-1", async (recording, fileUri) => {
    uploads.push({ recording, fileUri });
  });

  await recorded.stop();
  await recorded.start();
  expect(calls).toEqual(["stop", "record file:///recordings/1-call-1.flac", "start"]);
  expect(uploads).toEqual([]);

  const gone = removed();
  await recorded.stop();
  expect(await gone).toBe("file:///recordings/1-call-1.flac");
  expect(uploads).toEqual([
    {
      recording: { callId: "call-1", startedAtMs: 1_764_515_281_031 },
      fileUri: "file:///recordings/1-call-1.flac",
    },
  ]);
  expect(stored.size).toBe(0);
  expect(lines).toContain("[voice] recording uploading 3.0 MB");
});

it("keeps a recording whose upload failed and sends it after the next call", async () => {
  const { engine } = fakeEngine(async () => 1000);
  const { files, stored, removed } = fakeFiles();
  const first = call(engine, files, "call-1", async () => {
    throw new Error("offline");
  });
  await first.recorded.start();
  const failed = first.logged(
    "[voice] recording upload failed, kept for the next call: Error: offline",
  );
  await first.recorded.stop();
  await failed;

  const uploads: string[] = [];
  const second = call(engine, files, "call-2", async (recording) => {
    uploads.push(recording.callId);
  });
  await second.recorded.start();
  expect([...stored.keys()]).toEqual([
    "file:///recordings/1-call-1.flac",
    "file:///recordings/2-call-2.flac",
  ]);

  const both = Promise.all([removed(), removed()]);
  await second.recorded.stop();
  expect(await both).toEqual([
    "file:///recordings/1-call-1.flac",
    "file:///recordings/2-call-2.flac",
  ]);
  expect(uploads).toEqual(["call-1", "call-2"]);
});

it("goes on with the call when the recorder fails to start", async () => {
  const { engine, calls } = fakeEngine(async () => {
    throw new Error("flac unsupported");
  });
  const { files } = fakeFiles();
  const { recorded, lines } = call(engine, files, "call-1", async () => {});

  await recorded.start();

  expect(calls.at(-1)).toBe("start");
  expect(lines).toEqual(["[voice] recording failed to start: Error: flac unsupported"]);
});
