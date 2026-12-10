import { useAtomValue } from "@effect/atom-react";
import { isHomeThreadId, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg, type useMessages, plural, part } from "gt-react-native";

import type {
  ThreadFeedEntry,
  ThreadFeedMessage,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { environmentThreadShells } from "../../state/threads";
import { groupVoiceRelays, VOICE_THREAD_TAG, voiceRelayCard } from "./groupVoiceRelays";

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

export function voiceRelayFoldLabels(
  message: ThreadFeedMessage,
  m: ReturnType<typeof useMessages>,
): { readonly label: string; readonly summary: string } | undefined {
  const card = voiceRelayCard(message);
  if (card === undefined) return undefined;
  return {
    label: m(msg("Voice session")),
    summary: m(
      msg`${plural({ requests: card.requests }, { one: part`${{ requests: card.requests }} request`, other: part`${{ requests: card.requests }} requests` })} · ${{ minutes: card.minutes }} min`,
    ),
  };
}
