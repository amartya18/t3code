import type { AgentCallAnswerResult, AgentCallStatus } from "@t3tools/contracts/agentCall";
import { describe, expect, it, vi } from "vite-plus/test";

import type { VoipCall, VoipCallEvent } from "../../../modules/t3-voip-call";
import type { AgentCallWanted } from "../home-voice/homeVoiceCall";
import { createAgentCallController, type AgentCallReport } from "./agentCallController";

const CALL: VoipCall = {
  callId: "4f1c3a52-1d0e-4a8b-9a51-3c2d7e6f8a90",
  callerName: "Fix relay",
  callerThreadId: "relay-thread",
  environmentId: "env-1",
  expiresAt: 1_800_000_030_000,
};
const ANSWERED: AgentCallAnswerResult = {
  kind: "ok",
  callerName: "Fix relay" as never,
  callerThreadId: "relay-thread" as never,
  reason: "The deploy failed" as never,
  opener: "Hi Amar, the relay deploy failed." as never,
};

const incoming: VoipCallEvent = { ...CALL, type: "incoming" };
const answerRequested: VoipCallEvent = { ...CALL, type: "answerRequested" };
const audioActivated: VoipCallEvent = { type: "audioActivated" };
const ended = (reason: "completed" | "declined" | "missed" | "filtered" | "failed") =>
  ({ ...CALL, type: "ended", reason }) as const;

function portSteps() {
  let calls = 0;
  let awaited = 0;
  const waiting: Array<{ readonly at: number; readonly resolve: () => void }> = [];
  return {
    next(): Promise<void> {
      const at = ++awaited;
      return at <= calls
        ? Promise.resolve()
        : new Promise((resolve) => waiting.push({ at, resolve }));
    },
    called() {
      calls += 1;
      for (const waiter of waiting.filter((candidate) => candidate.at <= calls)) waiter.resolve();
    },
  };
}

function phone(
  options: {
    readonly busy?: boolean;
    readonly sessionStarts?: boolean;
    readonly answerHeld?: boolean;
  } = {},
) {
  const steps = portSteps();
  const reported = portSteps();
  const step =
    <A extends ReadonlyArray<unknown>, R>(result: R) =>
    (..._args: A) => {
      steps.called();
      return Promise.resolve(result);
    };
  const native = {
    fulfillAnswer: vi.fn(step<[string], boolean>(options.answerHeld ?? true)),
    failAnswer: vi.fn(step<[string], void>(undefined)),
    reportConnected: vi.fn(step<[string], void>(undefined)),
    endCall: vi.fn(step<[string, string], void>(undefined)),
    hangUp: vi.fn(step<[string], void>(undefined)),
    setMuted: vi.fn(step<[string, boolean], void>(undefined)),
  };
  const answer = Promise.withResolvers<AgentCallAnswerResult>();
  const reports: AgentCallReport[] = [];
  const watching = { onStatus: null as ((status: AgentCallStatus) => void) | null, stops: 0 };
  const server = {
    wakeConnection: vi.fn(),
    answer: vi.fn(() => answer.promise),
    report: vi.fn(async (_call: VoipCall, report: AgentCallReport) => {
      reports.push(report);
      reported.called();
    }),
    watch: vi.fn((_call: VoipCall, onStatus: (status: AgentCallStatus) => void) => {
      watching.onStatus = onStatus;
      return () => {
        watching.stops += 1;
      };
    }),
  };
  const voice = {
    prepare: vi.fn(),
    otherSessionLive: vi.fn(() => options.busy ?? false),
    start: vi.fn(async (_call: VoipCall, _brief: unknown, _wanted: AgentCallWanted) => {
      steps.called();
      return options.sessionStarts ?? true;
    }),
    audio: vi.fn(),
    end: vi.fn(),
    setMuted: vi.fn(),
  };
  const controller = createAgentCallController({ native, server, voice, log: () => {} });
  return {
    controller,
    native,
    server,
    voice,
    reports,
    watching,
    answer,
    nextStep: () => steps.next(),
    nextReport: () => reported.next(),
    serverSays: (status: AgentCallStatus) => watching.onStatus?.(status),
  };
}

async function answered(test: ReturnType<typeof phone>) {
  test.controller.handle(incoming);
  test.controller.handle(answerRequested);
  test.answer.resolve(ANSWERED);
  await test.nextStep();
  test.controller.handle(audioActivated);
  await test.nextStep();
}

async function answeredAndLive(test: ReturnType<typeof phone>) {
  await answered(test);
  test.controller.sessionLive(CALL.callId, "voice-thread");
}

describe("an agent call that rings", () => {
  it("brings up its server, readies the voice and watches the call", () => {
    const test = phone();
    test.controller.handle(incoming);

    expect(test.server.wakeConnection).toHaveBeenCalledWith(CALL);
    expect(test.voice.prepare).toHaveBeenCalled();
    expect(test.server.watch).toHaveBeenCalledWith(CALL, expect.any(Function));
  });

  it("ends when the server cancels it, telling CallKit why", () => {
    const test = phone();
    test.controller.handle(incoming);
    test.serverSays({ state: "ended", endReason: "cancelled" });

    expect(test.native.endCall).toHaveBeenCalledWith(CALL.callId, "remoteEnded");
    expect(test.watching.stops).toBe(1);
    expect(test.reports).toEqual([]);
  });

  it("ends as answered elsewhere when another device takes it", () => {
    const test = phone();
    test.controller.handle(incoming);
    test.serverSays({ state: "ringing" });
    test.serverSays({ state: "connecting" });

    expect(test.native.endCall).toHaveBeenCalledOnce();
    expect(test.native.endCall).toHaveBeenCalledWith(CALL.callId, "answeredElsewhere");
  });

  it.each(["declined", "missed", "filtered"] as const)(
    "reports a call %s on this phone",
    (reason) => {
      const test = phone();
      test.controller.handle(incoming);
      test.controller.handle(ended(reason));

      expect(test.reports).toEqual([{ event: "ended", endReason: reason }]);
      expect(test.watching.stops).toBe(1);
      expect(test.native.endCall).not.toHaveBeenCalled();
    },
  );

  it("turns a call away while another voice session is live", () => {
    const test = phone({ busy: true });
    test.controller.handle(incoming);

    expect(test.native.endCall).toHaveBeenCalledWith(CALL.callId, "remoteEnded");
    expect(test.reports).toEqual([{ event: "ended", endReason: "busy" }]);
    expect(test.server.watch).not.toHaveBeenCalled();
  });

  it("ignores repeated events", () => {
    const test = phone();
    test.controller.handle(incoming);
    test.controller.handle(incoming);
    test.controller.handle(ended("declined"));
    test.controller.handle(ended("declined"));
    test.controller.handle(answerRequested);

    expect(test.server.watch).toHaveBeenCalledOnce();
    expect(test.reports).toEqual([{ event: "ended", endReason: "declined" }]);
    expect(test.server.answer).not.toHaveBeenCalled();
  });
});

describe("answering", () => {
  it("lets CallKit connect once the server gives this phone the call, then opens the voice session", async () => {
    const test = phone();
    test.controller.handle(incoming);
    test.controller.handle(answerRequested);
    test.controller.handle(answerRequested);
    expect(test.server.answer).toHaveBeenCalledOnce();
    expect(test.native.fulfillAnswer).not.toHaveBeenCalled();

    test.answer.resolve(ANSWERED);
    await test.nextStep();
    expect(test.native.fulfillAnswer).toHaveBeenCalledWith(CALL.callId);
    expect(test.voice.start).not.toHaveBeenCalled();

    test.controller.handle(audioActivated);
    await test.nextStep();
    expect(test.voice.start).toHaveBeenCalledWith(CALL, ANSWERED, expect.any(Function));
    expect(test.native.reportConnected).not.toHaveBeenCalled();

    test.controller.sessionLive(CALL.callId, "voice-thread");
    expect(test.native.reportConnected).toHaveBeenCalledWith(CALL.callId);
    expect(test.reports).toEqual([{ event: "connected", voiceThreadId: "voice-thread" }]);
    expect(test.watching.stops).toBe(1);
  });

  it("opens the voice session when CallKit activated audio before the answer went through", async () => {
    const test = phone();
    test.controller.handle(incoming);
    test.controller.handle(answerRequested);
    test.controller.handle(audioActivated);
    test.answer.resolve(ANSWERED);
    await test.nextStep();
    await test.nextStep();

    expect(test.native.fulfillAnswer).toHaveBeenCalledWith(CALL.callId);
    expect(test.voice.start).toHaveBeenCalledWith(CALL, ANSWERED, expect.any(Function));
  });

  it("ends the call when CallKit no longer held its answer", async () => {
    const test = phone({ answerHeld: false });
    test.controller.handle(incoming);
    test.controller.handle(answerRequested);
    test.answer.resolve(ANSWERED);
    await test.nextReport();
    test.controller.handle(audioActivated);

    expect(test.reports).toEqual([{ event: "ended", endReason: "failed" }]);
    expect(test.voice.start).not.toHaveBeenCalled();
  });

  it("fails the answer when the call is gone from the server", async () => {
    const test = phone();
    test.controller.handle(incoming);
    test.controller.handle(answerRequested);
    test.answer.resolve({ kind: "gone", state: "ended", endReason: "cancelled" });
    await test.nextStep();

    expect(test.native.failAnswer).toHaveBeenCalledWith(CALL.callId);
    expect(test.native.fulfillAnswer).not.toHaveBeenCalled();
    expect(test.reports).toEqual([{ event: "ended", endReason: "failed" }]);
  });

  it("fails the answer when the server can't be reached", async () => {
    const test = phone();
    test.controller.handle(incoming);
    test.controller.handle(answerRequested);
    test.answer.reject(new Error("env-1 is not connected."));
    await test.nextStep();

    expect(test.native.failAnswer).toHaveBeenCalledWith(CALL.callId);
    expect(test.reports).toEqual([{ event: "ended", endReason: "failed" }]);
  });

  it("hangs up when no voice session can open for the call", async () => {
    const test = phone({ sessionStarts: false });
    test.controller.handle(incoming);
    test.controller.handle(answerRequested);
    test.answer.resolve(ANSWERED);
    await test.nextStep();
    test.controller.handle(audioActivated);
    await test.nextStep();
    await test.nextStep();

    expect(test.native.endCall).toHaveBeenCalledWith(CALL.callId, "failed");
    expect(test.reports).toEqual([{ event: "ended", endReason: "failed" }]);
  });

  it("ends a call the server gave up on before its voice was ready", async () => {
    const test = phone();
    test.controller.handle(incoming);
    test.controller.handle(answerRequested);
    test.answer.resolve(ANSWERED);
    await test.nextStep();
    test.serverSays({ state: "ended", endReason: "failed" });

    expect(test.native.endCall).toHaveBeenCalledWith(CALL.callId, "failed");
    expect(test.voice.end).toHaveBeenCalledWith(CALL.callId);
  });

  it.each([
    [
      "Amar hangs up",
      (test: ReturnType<typeof phone>) => test.controller.handle(ended("declined")),
    ],
    [
      "the server ends it",
      (test: ReturnType<typeof phone>) => test.serverSays({ state: "ended", endReason: "failed" }),
    ],
  ])("stops wanting the voice it is loading once %s", async (_name, endCall) => {
    const test = phone();
    test.controller.handle(incoming);
    test.controller.handle(answerRequested);
    test.answer.resolve(ANSWERED);
    await test.nextStep();
    test.controller.handle(audioActivated);
    await test.nextStep();
    const wanted = test.voice.start.mock.calls[0]![2];
    expect(wanted()).toEqual({ muted: false });

    endCall(test);
    expect(wanted()).toBeNull();
  });

  it("starts the voice muted when Amar muted the call while it connected", async () => {
    const test = phone();
    test.controller.handle(incoming);
    test.controller.handle(answerRequested);
    test.controller.handle({ ...CALL, type: "muted", muted: true });
    test.answer.resolve(ANSWERED);
    await test.nextStep();
    test.controller.handle(audioActivated);
    await test.nextStep();
    const wanted = test.voice.start.mock.calls[0]![2];
    expect(wanted()).toEqual({ muted: true });

    test.controller.sessionMuted(CALL.callId, true);
    expect(test.native.setMuted).not.toHaveBeenCalled();
    test.controller.handle({ ...CALL, type: "muted", muted: false });
    expect(wanted()).toEqual({ muted: false });
  });

  it("counts a hang-up before the voice was ready as failed, not declined", async () => {
    const test = phone();
    test.controller.handle(incoming);
    test.controller.handle(answerRequested);
    test.answer.resolve(ANSWERED);
    await test.nextStep();
    test.controller.handle(ended("declined"));

    expect(test.reports).toEqual([{ event: "ended", endReason: "failed" }]);
  });
});

describe("a connected call", () => {
  it("completes when Amar hangs up in the app, through CallKit", async () => {
    const test = phone();
    await answeredAndLive(test);

    test.controller.sessionEnded(CALL.callId);
    expect(test.native.hangUp).toHaveBeenCalledWith(CALL.callId);
    test.controller.handle(ended("completed"));
    test.controller.sessionEnded(CALL.callId);

    expect(test.native.hangUp).toHaveBeenCalledOnce();
    expect(test.reports).toEqual([
      { event: "connected", voiceThreadId: "voice-thread" },
      { event: "ended", endReason: "completed" },
    ]);
    expect(test.voice.end).toHaveBeenCalledWith(CALL.callId);
  });

  it("completes and ends the session when Amar hangs up in CallKit", async () => {
    const test = phone();
    await answeredAndLive(test);
    test.controller.handle(ended("completed"));

    expect(test.reports.at(-1)).toEqual({ event: "ended", endReason: "completed" });
    expect(test.voice.end).toHaveBeenCalledWith(CALL.callId);
  });

  it.each([
    ["the voice loads", false],
    ["the call is live", true],
  ])("tells the voice when CallKit takes the audio and gives it back while %s", async (_, live) => {
    const test = phone();
    await answered(test);
    if (live) test.controller.sessionLive(CALL.callId, "voice-thread");
    expect(test.voice.audio).not.toHaveBeenCalled();

    test.controller.handle({ type: "audioDeactivated" });
    test.controller.handle(audioActivated);
    expect(test.voice.audio.mock.calls).toEqual([[false], [true]]);
    expect(test.voice.start).toHaveBeenCalledOnce();
  });

  it("keeps the app's mute and CallKit's in step both ways", async () => {
    const test = phone();
    await answeredAndLive(test);

    test.controller.handle({ ...CALL, type: "muted", muted: true });
    expect(test.voice.setMuted).toHaveBeenCalledWith(CALL.callId, true);
    test.controller.sessionMuted(CALL.callId, true);
    expect(test.native.setMuted).not.toHaveBeenCalled();

    test.controller.sessionMuted(CALL.callId, false);
    expect(test.native.setMuted).toHaveBeenCalledWith(CALL.callId, false);
  });
});
