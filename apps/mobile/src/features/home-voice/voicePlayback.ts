import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import { writeFileAtomically } from "../../lib/atomic-file";
import { appAtomRegistry } from "../../state/atom-registry";
import type { ReplyPlayback } from "./voiceSpeechTypes";

const PlaybackRecord = Schema.Struct({
  replies: Schema.Record(Schema.String, Schema.Union([Schema.Literal("whole"), Schema.Number])),
});
export type PlaybackRecord = typeof PlaybackRecord.Type;
const PlaybackRecordJson = Schema.fromJsonString(PlaybackRecord);
const decodeRecord = Schema.decodeUnknownOption(PlaybackRecordJson);
const encodeRecord = Schema.encodeSync(PlaybackRecordJson);

export const readPlaybackRecord = (raw: string) => Option.getOrNull(decodeRecord(raw));

export function playbackRecord(playback: ReadonlyMap<string, ReplyPlayback>): PlaybackRecord {
  const heard = (reply: ReplyPlayback) =>
    reply.kind === "whole" ? "whole" : reply.kind === "cut" ? reply.heard : reply.started;
  return { replies: Object.fromEntries([...playback].map(([id, reply]) => [id, heard(reply)])) };
}

async function recordFile(name: string) {
  const { File, Paths } = await import("expo-file-system");
  return new File(Paths.document, "voice-playback", name);
}

// Kept alive: the writer reads back what it set, and a dropped node would read as no record.
const recordAtom = Atom.family((name: string) =>
  Atom.writable(
    (get): PlaybackRecord | null => {
      void recordFile(name)
        .then((file) => (file.exists ? file.text() : null))
        .then((raw) => {
          const record = raw === null ? null : readPlaybackRecord(raw);
          if (record !== null && Option.getOrNull(get.self<PlaybackRecord | null>()) === null) {
            get.setSelf(record);
          }
        })
        .catch(() => {});
      return null;
    },
    (ctx, record: PlaybackRecord) => ctx.setSelf(record),
  ).pipe(Atom.keepAlive, Atom.withLabel(`home-voice:playback:${name}`)),
);

const recordName = ({ environmentId, threadId }: ScopedThreadRef) =>
  `${encodeURIComponent(environmentId)}~${threadId}.json`;

export const playbackRecordAtom = (thread: ScopedThreadRef) => recordAtom(recordName(thread));

export function recordPlayback(thread: ScopedThreadRef) {
  const name = recordName(thread);
  const atom = recordAtom(name);
  let last: ReadonlyMap<string, ReplyPlayback> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writes = Promise.resolve();
  const write = () => {
    clearTimeout(timer);
    timer = undefined;
    const record = appAtomRegistry.get(atom);
    if (record === null || Object.keys(record.replies).length === 0) return;
    writes = writes
      .then(async () => writeFileAtomically(await recordFile(name), encodeRecord(record)))
      .catch(() => {});
  };
  return {
    update: (playback: ReadonlyMap<string, ReplyPlayback>) => {
      if (playback === last) return;
      last = playback;
      appAtomRegistry.set(atom, playbackRecord(playback));
      timer ??= setTimeout(write, 1_000);
    },
    flush: () => {
      if (timer !== undefined) write();
    },
  };
}

export type PlaybackRecorder = ReturnType<typeof recordPlayback>;
