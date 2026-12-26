import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AgentCallId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PushDeviceId } from "@t3tools/contracts/pushNotifications";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { type AgentCallAnswerResult, type AgentCallStatus } from "@t3tools/contracts/agentCall";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { VoipCall } from "../../../modules/t3-voip-call";
import { wakeConnectionsForCall } from "../../connection/platform";
import { connectionAtomRuntime } from "../../connection/runtime";
import { runtime } from "../../lib/runtime";
import * as MobileStorage from "../../persistence/mobile-storage";
import { appAtomRegistry } from "../../state/atom-registry";
import { firstAtomValue } from "../../state/first-atom-value";
import { environmentConnectedAtom } from "../../state/use-remote-environment-registry";
import type { AgentCallPorts, AgentCallReport } from "./agentCallController";

/** CallKit fails a held answer after 20 s, so the connection and the answer fit inside it. */
const ANSWER_CONNECT_WAIT_MS = 12_000;
const ANSWER_REQUEST_MS = 6_000;
const REPORT_CONNECT_WAIT_MS = 30_000;

const answerCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "agent-call:answer",
  tag: WS_METHODS.agentCallAnswer,
});

const reportCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "agent-call:report",
  tag: WS_METHODS.agentCallReport,
});

const watchAtom = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "agent-call:watch",
  tag: WS_METHODS.agentCallWatch,
  idleTtlMs: 0,
  completeWhen: (status) => status.state === "ended",
});

const deviceId = () =>
  runtime
    .runPromise(
      MobileStorage.MobileStorage.pipe(Effect.flatMap((s) => s.loadOrCreateAgentAwarenessDeviceId)),
    )
    .then(PushDeviceId.make);

function connected(environmentId: EnvironmentId, waitMs: number): Promise<true | null> {
  const atom = Atom.make((get) => (get(environmentConnectedAtom(environmentId)) ? true : null));
  return firstAtomValue(atom, waitMs);
}

function within<A>(promise: Promise<A>, ms: number, what: string): Promise<A> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function answer(call: VoipCall): Promise<AgentCallAnswerResult> {
  const environmentId = EnvironmentId.make(call.environmentId);
  if ((await connected(environmentId, ANSWER_CONNECT_WAIT_MS)) === null) {
    throw new Error(`${environmentId} did not connect in time`);
  }
  const input = { callId: AgentCallId.make(call.callId), deviceId: await deviceId() };
  const result = await within(
    runAtomCommand(
      appAtomRegistry,
      answerCommand,
      { environmentId, input },
      { reportFailure: false },
    ),
    ANSWER_REQUEST_MS,
    "agentCall.answer",
  );
  if (result._tag !== "Success") throw squashAtomCommandFailure(result);
  return result.value;
}

async function report(call: VoipCall, next: AgentCallReport): Promise<void> {
  const environmentId = EnvironmentId.make(call.environmentId);
  await connected(environmentId, REPORT_CONNECT_WAIT_MS);
  const target = { callId: AgentCallId.make(call.callId), deviceId: await deviceId() };
  const input =
    next.event === "connected"
      ? { ...target, event: next.event, voiceThreadId: ThreadId.make(next.voiceThreadId) }
      : { ...target, event: next.event, endReason: next.endReason };
  const result = await runAtomCommand(
    appAtomRegistry,
    reportCommand,
    { environmentId, input },
    { reportFailure: false },
  );
  if (result._tag !== "Success") throw squashAtomCommandFailure(result);
}

function watch(call: VoipCall, onStatus: (status: AgentCallStatus) => void): () => void {
  const atom = watchAtom({
    environmentId: EnvironmentId.make(call.environmentId),
    input: { callId: AgentCallId.make(call.callId) },
  });
  return appAtomRegistry.subscribe(
    atom,
    (result) => {
      if (AsyncResult.isSuccess(result)) onStatus(result.value);
    },
    { immediate: true },
  );
}

export const agentCallServer: AgentCallPorts["server"] = {
  wakeConnection: () => wakeConnectionsForCall(),
  answer,
  report,
  watch,
};
