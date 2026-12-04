import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  AUDIO_MAX_BYTES,
  OUTBOX_MAX_AGE_MS,
  planDrain,
  uploadFailureVerdict,
  uploadStatusVerdict,
  type DrainContext,
  type OutboxCall,
} from "./voiceDiagnosticsPlan";

const environmentId = EnvironmentId.make("env-1");
const NOW = 100 * OUTBOX_MAX_AGE_MS;

function call(
  threadId: string,
  options: { openedAtMs?: number; audio?: number | null; audioStartedAtMs?: number | null } = {},
): OutboxCall {
  return {
    threadId,
    sidecarUri: `${threadId}.json`,
    sidecar: {
      environmentId,
      openedAtMs: options.openedAtMs ?? NOW - 1000,
      audioStartedAtMs: options.audioStartedAtMs === undefined ? 5 : options.audioStartedAtMs,
    },
    log: { uri: `${threadId}.log`, bytes: 10 },
    audio: options.audio === null ? null : { uri: `${threadId}.flac`, bytes: options.audio ?? 100 },
  };
}

const context: DrainContext = {
  nowMs: NOW,
  diagnostics: true,
  audio: true,
};

describe("planDrain", () => {
  it("uploads each closed call's log and audio, oldest call first", () => {
    const plan = planDrain([call("a"), call("b")], context);
    expect(plan.drop).toEqual([]);
    expect(plan.calls.map((planned) => [planned.threadId, planned.log, planned.audio])).toEqual([
      ["a", { kind: "log", uri: "a.log" }, { kind: "audio", uri: "a.flac", startedAtMs: 5 }],
      ["b", { kind: "log", uri: "b.log" }, { kind: "audio", uri: "b.flac", startedAtMs: 5 }],
    ]);
  });

  it("deletes everything when diagnostics is off, and only audio when audio is off", () => {
    expect(planDrain([call("a")], { ...context, diagnostics: false })).toEqual({
      drop: ["a.log", "a.flac", "a.json"],
      calls: [],
    });
    const audioOff = planDrain([call("a")], { ...context, audio: false });
    expect(audioOff.drop).toEqual(["a.flac"]);
    expect(audioOff.calls[0]?.audio).toBeNull();
  });

  it("deletes calls past the age bound, orphans, oversized audio and audio with no start", () => {
    const orphan: OutboxCall = { ...call("orphan"), sidecarUri: null, sidecar: null };
    const unreadable: OutboxCall = { ...call("unreadable"), sidecar: null };
    const plan = planDrain(
      [
        call("old", { openedAtMs: NOW - OUTBOX_MAX_AGE_MS - 1 }),
        orphan,
        unreadable,
        call("huge", { audio: AUDIO_MAX_BYTES + 1 }),
        call("unstarted", { audioStartedAtMs: null }),
        call("empty", { audio: 0 }),
      ],
      context,
    );
    expect(plan.drop.toSorted()).toEqual(
      [
        "old.log",
        "old.flac",
        "old.json",
        "orphan.log",
        "orphan.flac",
        "unreadable.log",
        "unreadable.flac",
        "unreadable.json",
        "huge.flac",
        "unstarted.flac",
        "empty.flac",
      ].toSorted(),
    );
    expect(plan.calls.map((planned) => [planned.threadId, planned.audio])).toEqual([
      ["huge", null],
      ["unstarted", null],
      ["empty", null],
    ]);
  });

  it("deletes every call older than the first that does not fit the outbox bound", () => {
    const big = { ...call("big", { audio: AUDIO_MAX_BYTES - 10 }) };
    const calls = [
      call("small-oldest", { audio: null }),
      ...Array.from({ length: 7 }, (_, index) =>
        call(`older${index}`, { audio: AUDIO_MAX_BYTES - 10 }),
      ),
      big,
      call("newest", { audio: AUDIO_MAX_BYTES - 10 }),
    ];
    const plan = planDrain(calls, context);
    expect(plan.calls.map((planned) => planned.threadId)).not.toContain("small-oldest");
    expect(plan.drop).toContain("small-oldest.log");
  });

  it("keeps the newest calls within the outbox size bound", () => {
    const big = AUDIO_MAX_BYTES - 10;
    const calls = Array.from({ length: 10 }, (_, index) => call(`c${index}`, { audio: big }));
    const plan = planDrain(calls, context);
    expect(plan.calls.map((planned) => planned.threadId)).toEqual([
      "c2",
      "c3",
      "c4",
      "c5",
      "c6",
      "c7",
      "c8",
      "c9",
    ]);
    expect(plan.drop).toEqual(["c1.log", "c1.flac", "c1.json", "c0.log", "c0.flac", "c0.json"]);
  });
});

describe("uploadFailureVerdict", () => {
  it.each([
    [{ _tag: "EnvironmentRequestInvalidError" }, "drop"],
    [{ _tag: "RemoteEnvironmentAuthUndeclaredStatusError", status: 413 }, "drop"],
    [{ _tag: "RemoteEnvironmentAuthUndeclaredStatusError", status: 404 }, "retry"],
    [{ _tag: "RemoteEnvironmentAuthUndeclaredStatusError", status: 405 }, "retry"],
    [{ _tag: "RemoteEnvironmentAuthUndeclaredStatusError", status: 429 }, "retry"],
    [{ _tag: "RemoteEnvironmentAuthUndeclaredStatusError", status: 502 }, "retry"],
    [{ _tag: "EnvironmentAuthInvalidError" }, "retry"],
    [{ _tag: "EnvironmentScopeRequiredError" }, "retry"],
    [{ _tag: "EnvironmentInternalError" }, "retry"],
    [{ _tag: "RemoteEnvironmentAuthTimeoutError" }, "retry"],
    [{ _tag: "RemoteEnvironmentAuthInvalidJsonError" }, "retry"],
  ] as const)("%o is %s", (error, verdict) => {
    expect(uploadFailureVerdict(error)).toBe(verdict);
  });
});

describe("uploadStatusVerdict", () => {
  it.each([
    [204, "sent"],
    [400, "drop"],
    [413, "drop"],
    [401, "retry"],
    [404, "retry"],
    [429, "retry"],
    [502, "retry"],
  ] as const)("HTTP %i is %s", (status, verdict) => {
    expect(uploadStatusVerdict(status)).toBe(verdict);
  });
});
