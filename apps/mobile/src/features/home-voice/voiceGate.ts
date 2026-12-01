import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type ScopedThreadRef,
  type VoiceGateAnswer,
  type VoiceGateAskInput,
  WS_METHODS,
} from "@t3tools/contracts";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../state/atom-registry";

/** The call's warm gate on the server, open exactly while something reads this. */
export const voiceGateAtom = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "home-voice:gate",
  tag: WS_METHODS.voiceGateOpen,
  idleTtlMs: 0,
});

const holdGate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "home-voice:gate-hold",
  tag: WS_METHODS.voiceGateHold,
});

export async function holdVoiceSends(thread: ScopedThreadRef, held: boolean): Promise<void> {
  const result = await runAtomCommand(
    appAtomRegistry,
    holdGate,
    { environmentId: thread.environmentId, input: { callId: thread.threadId, held } },
    { reportFailure: false },
  );
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
}

const askGate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "home-voice:gate-ask",
  tag: WS_METHODS.voiceGateAsk,
});

export async function askVoiceGate(
  thread: ScopedThreadRef,
  question: Omit<VoiceGateAskInput, "callId">,
): Promise<VoiceGateAnswer> {
  const result = await runAtomCommand(
    appAtomRegistry,
    askGate,
    { environmentId: thread.environmentId, input: { callId: thread.threadId, ...question } },
    { reportFailure: false },
  );
  if (result._tag === "Success") return result.value;
  throw squashAtomCommandFailure(result);
}
