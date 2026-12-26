import { useAtomValue } from "@effect/atom-react";
import { isHomeThreadId } from "@t3tools/contracts/home";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { environmentThreadShells } from "../../state/threads";
import { groupVoiceRelays, VOICE_THREAD_TAG } from "./groupVoiceRelays";

const voiceThreadKeysAtom = Atom.make((get) =>
  get(environmentThreadShells.threadShellsAtom)
    .filter((shell) => shell.source.tags?.includes(VOICE_THREAD_TAG) === true)
    .map((shell) => scopedThreadKey(shell.environmentId, shell.id))
    .sort()
    .join("\n"),
).pipe(Atom.withLabel("home-voice:voice-thread-keys"));

const noVoiceThreadKeysAtom = Atom.make("");

export function useVoiceRelayFeed(
  feed: ReadonlyArray<ThreadFeedEntry>,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ReadonlyArray<ThreadFeedEntry> {
  const keys = useAtomValue(isHomeThreadId(threadId) ? voiceThreadKeysAtom : noVoiceThreadKeysAtom);
  if (keys === "") return feed;
  const voiceKeys = new Set(keys.split("\n"));
  return groupVoiceRelays(feed, (id) => voiceKeys.has(scopedThreadKey(environmentId, id)));
}
