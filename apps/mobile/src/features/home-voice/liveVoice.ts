import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type LiveVoiceEvent } from "@t3tools/contracts";
import { requireOptionalNativeModule, type EventSubscription } from "expo";
import Constants from "expo-constants";
import { msg } from "gt-react-native";
import { useEffect } from "react";
import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { homeEnvironment, homeQuestionsAtom } from "../../state/home";
import { openCallLog, voiceLog } from "./voiceDiagnostics";
import {
  endVoiceSession,
  updateVoiceSession,
  voiceSessionAtom,
  type VoiceSession,
} from "./voiceSession";

interface NativeCall {
  start(id: string): Promise<void>;
  answer(id: string, sdp: string): Promise<void>;
  audio(id: string, muted: boolean, speaker: boolean): Promise<void>;
  /** Resolves to the call's last native state, or an empty object when a failure already reported it. */
  stop(id: string): Promise<Record<string, unknown>>;
  addListener(
    name: "state",
    listener: (event: {
      id: string;
      state: "offer" | "paused" | "connected" | "ended" | "denied";
      offer: string;
    }) => void,
  ): EventSubscription;
  /** Peer, ICE, data channel, RTP counters and audio route; never SDP, addresses or audio. */
  addListener(
    name: "diagnostic",
    listener: (event: { id: string } & Record<string, unknown>) => void,
  ): EventSubscription;
  addListener(
    name: "micLevel",
    listener: (event: { level: number; atMs: number }) => void,
  ): EventSubscription;
}

const native =
  Constants.expoConfig?.extra?.appVariant === "development"
    ? requireOptionalNativeModule<NativeCall>("T3LiveVoice")
    : null;
export const liveVoice = native?.start ? native : null;

function outcome(result: AtomCommandResult<unknown, unknown>) {
  if (result._tag === "Success") return "ended";
  if (isAtomCommandInterrupted(result)) return "interrupted";
  if (isAtomCommandOutcomeUnknown(result)) return "lost transport";
  const error = squashAtomCommandFailure(result);
  return `failed ${typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "error"}`;
}

function connect(call: NativeCall, thread: VoiceSession["thread"], peer: VoiceSession["peer"]) {
  const { environmentId, threadId: id } = thread;
  const controller = new AbortController();
  const closeLog = openCallLog(thread);
  let answered = false;
  const current = () =>
    !controller.signal.aborted && appAtomRegistry.get(voiceSessionAtom)?.thread === thread;
  const fail = (denied = false) => {
    if (!current()) return;
    endVoiceSession();
    Dialog.alert(
      denied
        ? m(msg("Microphone access is off"))
        : m(
            msg(
              "GPT-Live disconnected. Check your connection and Codex allowance, then call again.",
            ),
          ),
    );
  };
  const receive = (event: LiveVoiceEvent) => {
    if (!current()) return;
    if (event.type === "answer") {
      answered = true;
      voiceLog("live answer");
      void call.answer(id, event.sdp).catch(() => fail());
    }
    if (event.type === "transcript") {
      updateVoiceSession(({ live }) => {
        if (!live) return {};
        const lineId = String(live.lines.length);
        const line =
          event.role === "user"
            ? { kind: "user" as const, id: lineId, text: event.text }
            : { kind: "agent" as const, id: lineId, text: event.text, unheard: "" };
        return { live: { ...live, lines: [...live.lines, line] } };
      });
    }
  };
  const diagnostics = call.addListener("diagnostic", ({ id: callId, ...detail }) => {
    if (callId === id) voiceLog(`live ${JSON.stringify(detail)}`);
  });
  const events = call.addListener("state", (event) => {
    if (event.id !== id || !current()) return;
    switch (event.state) {
      case "offer": {
        const questions = appAtomRegistry
          .get(homeQuestionsAtom(scopedThreadKey(peer)))
          .slice(-12)
          .map(({ text, source }) => {
            const options = source.questions?.flatMap((q) => q.options.map((o) => o.label)) ?? [];
            return [source.title, text, ...options].join(". ").slice(0, 600);
          });
        const payload = { callId: id, main: peer.threadId, offer: event.offer, questions };
        const dial = (retry: boolean): Promise<void> =>
          runAtomCommand(
            appAtomRegistry,
            homeEnvironment.liveVoice,
            { environmentId, input: { payload, receive } },
            { signal: controller.signal, reportFailure: false },
          ).then((result) => {
            if (!current()) return;
            voiceLog(`live rpc ${outcome(result)}`);
            if (retry && !answered && isAtomCommandOutcomeUnknown(result)) return dial(false);
            fail();
          });
        voiceLog("live offer");
        void dial(true);
        break;
      }
      case "connected":
      case "paused":
        updateVoiceSession(({ live, liveAtMs }) =>
          live
            ? {
                liveAtMs: liveAtMs ?? Date.now(),
                live: { ...live, paused: event.state === "paused" },
              }
            : {},
        );
        break;
      case "denied":
      case "ended":
        fail(event.state === "denied");
        break;
    }
  });
  void call.start(id).catch(() => fail());
  return () => {
    controller.abort();
    events.remove();
    void call
      .stop(id)
      .then((last) => {
        if (Object.keys(last).length) voiceLog(`live ${JSON.stringify(last)}`);
      })
      .catch(() => {})
      .then(() => {
        diagnostics.remove();
        return closeLog();
      });
  };
}

export function LiveVoiceRunner({ session }: { readonly session: VoiceSession }) {
  const { thread, peer, muted, speaker } = session;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native peer and authenticated stream share the call lifetime
  useEffect(() => (liveVoice ? connect(liveVoice, thread, peer) : undefined), [thread, peer]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the native track and audio route
  useEffect(() => {
    void liveVoice?.audio(thread.threadId, muted, speaker);
  }, [thread, muted, speaker]);
  return null;
}
