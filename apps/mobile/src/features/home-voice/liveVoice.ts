import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { type LiveVoiceEvent } from "@t3tools/contracts";
import { requireOptionalNativeModule, type EventSubscription } from "expo";
import { msg } from "gt-react-native";
import { useEffect } from "react";
import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { homeEnvironment, homeQuestionsAtom } from "../../state/home";
import { openCallLog, voiceLog } from "./voiceDiagnostics";
import { VOICE_SUPPORT } from "./voiceEngine";
import {
  endVoiceSession,
  updateVoiceSession,
  voiceSessionAtom,
  type VoiceSession,
} from "./voiceSession";
import { regularVoiceHelps } from "./voiceSupport";

interface NativeCall {
  start(id: string): Promise<void>;
  heartbeat(id: string): Promise<void>;
  answer(id: string, sdp: string): Promise<void>;
  audio(id: string, muted: boolean, speaker: boolean): Promise<void>;
  stop(id: string): Promise<Record<string, unknown>>;
  addListener(
    name: "state",
    listener: (event: {
      id: string;
      state: "offer" | "paused" | "connected" | "ended" | "denied";
      offer: string;
    }) => void,
  ): EventSubscription;
  addListener(
    name: "diagnostic",
    listener: (event: { id: string } & Record<string, unknown>) => void,
  ): EventSubscription;
  addListener(
    name: "micLevel",
    listener: (event: { level: number; atMs: number }) => void,
  ): EventSubscription;
}

const native = requireOptionalNativeModule<NativeCall>("T3LiveVoice");
export const liveVoice = native?.heartbeat ? native : null;

type EndReason = Extract<LiveVoiceEvent, { type: "ended" }>["reason"] | "denied";
export function liveVoiceError(reason: EndReason) {
  switch (reason) {
    case "denied":
      return m(msg("Microphone access is off"));
    case "busy":
      return m(msg("GPT-Live is in use on another device."));
    case "changed":
      return m(msg("Check Main and Orchestrator before calling again."));
    case "allowance":
      return m(msg("Codex could not confirm included usage. Check your plan and limits."));
    case "setup":
      return m(
        msg(
          "GPT-Live is unavailable. Check the server setup, pairing permissions and Codex sign-in.",
        ),
      );
    case "disconnected":
      return m(msg("GPT-Live disconnected. Call again to reconnect."));
  }
}

export function alertLiveVoice(reason: EndReason) {
  const regular = m(msg("To use regular voice, turn off GPT-Live in Settings → Voice."));
  Dialog.alert(
    liveVoiceError(reason),
    regularVoiceHelps(VOICE_SUPPORT, reason) ? regular : undefined,
  );
}

function outcome(result: AtomCommandResult<unknown, unknown>) {
  if (result._tag === "Success") return "ended";
  if (isAtomCommandInterrupted(result)) return "interrupted";
  if (isAtomCommandOutcomeUnknown(result)) return "lost transport";
  return "failed";
}

function connect(call: NativeCall, thread: VoiceSession["thread"], peer: VoiceSession["peer"]) {
  const { environmentId, threadId: id } = thread;
  const controller = new AbortController();
  const closeLog = openCallLog(thread);
  let answered = false;
  let sequence = 0;
  const current = () =>
    !controller.signal.aborted && appAtomRegistry.get(voiceSessionAtom)?.thread === thread;
  const fail = (reason: EndReason = "disconnected") => {
    if (!current()) return;
    endVoiceSession();
    alertLiveVoice(reason);
  };
  const receive = (event: LiveVoiceEvent) => {
    if (!current()) return;
    if (event.type === "ended") return fail(event.reason);
    if (event.type === "heartbeat") {
      void call.heartbeat(id).catch(() => fail());
    }
    if (event.type === "repeat") {
      updateVoiceSession(({ live }) => (live ? { live: { ...live, repeat: true } } : {}));
    }
    if (event.type === "answer") {
      answered = true;
      voiceLog("live answer");
      void call.answer(id, event.sdp).catch(() => fail());
    }
    if (event.type === "transcript") {
      updateVoiceSession(({ live }) => {
        if (!live) return {};
        const lineId = String(sequence++);
        const line =
          event.role === "user"
            ? { kind: "user" as const, id: lineId, text: event.text }
            : { kind: "agent" as const, id: lineId, text: event.text, unheard: "" };
        return { live: { ...live, lines: [...live.lines.slice(-499), line] } };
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
        const payload = {
          version: 1 as const,
          main: peer.threadId,
          offer: event.offer,
          questions,
        };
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
        fail(event.state === "denied" ? "denied" : "disconnected");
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
    void liveVoice?.audio(thread.threadId, muted, speaker).catch(() => {
      if (appAtomRegistry.get(voiceSessionAtom)?.thread === thread) {
        endVoiceSession();
        alertLiveVoice("disconnected");
      }
    });
  }, [thread, muted, speaker]);
  return null;
}
