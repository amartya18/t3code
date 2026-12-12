import { isHomeThreadId } from "@t3tools/contracts";
import { addUserInteractionListener, type LiveActivity } from "expo-widgets";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import VoiceCallActivity, { type VoiceCallActivityProps } from "../../widgets/VoiceCallActivity";
import { voiceLog } from "./voiceDiagnostics";
import {
  endVoiceSession,
  voiceSessionAtom,
  type VoicePeer,
  type VoiceSession,
} from "./voiceSession";

type Activity = LiveActivity<VoiceCallActivityProps>;

interface Card {
  readonly threadId: string;
  readonly peer: VoicePeer;
  readonly liveAtMs: number | null;
}

function cardFor(session: VoiceSession | null): Card | null {
  if (session === null || session.call !== null) return null;
  return { threadId: session.thread.threadId, peer: session.peer, liveAtMs: session.liveAtMs };
}

const propsFor = ({ peer, liveAtMs }: Card): VoiceCallActivityProps => ({
  name: isHomeThreadId(peer.threadId) ? m(msg("Home")) : peer.name,
  liveAtMs,
  endLabel: m(msg({ context: "hang up a call" })`End`),
});

// iOS starts a Live Activity only while the app is in the foreground, so this runs at the tap.
function start(card: Card) {
  try {
    return VoiceCallActivity.start(propsFor(card));
  } catch (error) {
    voiceLog(`no lock screen card: ${String(error)}`);
    return null;
  }
}

function end(activity: Activity | null | undefined) {
  activity?.end("immediate").catch((error) => voiceLog(`lock screen card end: ${String(error)}`));
}

function endCardsLeftBehind() {
  try {
    for (const activity of VoiceCallActivity.getInstances()) end(activity);
    VoiceCallActivity.dismissEnded();
  } catch (error) {
    voiceLog(`could not clear lock screen cards: ${String(error)}`);
  }
}

export function installVoiceCallActivity(): () => void {
  endCardsLeftBehind();
  let shown: { readonly card: Card; readonly activity: Activity | null } | null = null;
  const sync = (session: VoiceSession | null) => {
    const card = cardFor(session);
    if (card !== null && shown?.card.threadId === card.threadId) {
      if (shown.activity === null) shown = { card, activity: start(card) };
      else if (shown.card.liveAtMs !== card.liveAtMs) {
        shown.activity
          .update(propsFor(card))
          .catch((error) => voiceLog(`lock screen card update: ${String(error)}`));
        shown = { card, activity: shown.activity };
      }
      return;
    }
    end(shown?.activity);
    shown = card && { card, activity: start(card) };
  };
  sync(appAtomRegistry.get(voiceSessionAtom));
  const stopSessions = appAtomRegistry.subscribe(voiceSessionAtom, sync);
  // expo-widgets reports a Live Activity button tap with the activity's id as its source.
  const taps = addUserInteractionListener((event) => {
    if (shown?.activity == null || event.source !== shown.activity.getId()) return;
    voiceLog("hung up from the lock screen");
    endVoiceSession();
  });
  return () => {
    taps.remove();
    stopSessions();
    end(shown?.activity);
  };
}
