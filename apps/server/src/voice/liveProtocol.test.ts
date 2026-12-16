import { expect, it } from "@effect/vitest";
import { RealtimeSession, requireIncludedUsage } from "./liveProtocol.ts";

const allowance = {
  primary: { usedPercent: 12, windowDurationMins: 10080 },
  secondary: null,
  rateLimitReachedType: null,
  spendControlReached: false,
  credits: { hasCredits: false, unlimited: false, balance: "0.00" },
  individualLimit: null,
  planType: "prolite",
};

it("requires positive evidence of included usage, weekly headroom and no credit balance", () => {
  const ok = {
    ordinaryUsageAllowed: true,
    rateLimits: allowance,
    rateLimitsByLimitId: { codex: allowance },
  };
  requireIncludedUsage(ok);
  for (const change of [
    { ordinaryUsageAllowed: false },
    { rateLimits: { ...allowance, primary: null } },
    { rateLimits: { ...allowance, credits: { ...allowance.credits, balance: "1" } } },
    { rateLimits: { ...allowance, primary: { ...allowance.primary, usedPercent: 50 } } },
    { rateLimitsByLimitId: { live: { ...allowance, spendControlReached: true } } },
    { rateLimitsByLimitId: { live: { ...allowance, rateLimitReachedType: "weekly" } } },
    { rateLimitsByLimitId: { live: { ...allowance, credits: undefined } } },
  ])
    expect(() => requireIncludedUsage({ ...ok, ...change })).toThrow();
});

function connected() {
  const session = new RealtimeSession();
  session.start();
  session.receive("thread/realtime/started", { version: "v3" });
  expect(session.receive("thread/realtime/sdp", { sdp: "answer" })).toEqual({
    type: "answer",
    sdp: "answer",
  });
  return session;
}

const handoff = {
  item: { type: "handoff_request", handoff_id: "one", input_transcript: "Pick blue." },
};
const turn = { turn: { id: "turn" } };
const blocked = { turnId: "turn", run: { eventName: "userPromptSubmit", status: "blocked" } };

it("releases a handoff once, only after the matching blocked turn completes", () => {
  const session = connected();
  expect(session.receive("thread/realtime/itemAdded", handoff)).toBeUndefined();
  expect(session.receive("thread/realtime/itemAdded", handoff)).toBeUndefined();
  expect(session.receive("turn/started", turn)).toBeUndefined();
  expect(session.receive("hook/completed", blocked)).toBeUndefined();
  expect(session.receive("turn/completed", turn)).toEqual({
    type: "handoff",
    id: "one",
    text: "Pick blue.",
  });
  expect(session.receive("thread/realtime/itemAdded", handoff)).toBeUndefined();
  expect(session.waiting).toBe(false);
});

it("rejects an unguarded turn, a worker inference attempt, a tool, or exhausted allowance", () => {
  const session = connected();
  session.receive("thread/realtime/itemAdded", handoff);
  session.receive("turn/started", turn);
  expect(() =>
    session.receive("hook/started", { turnId: "turn", run: { eventName: "preModelRequest" } }),
  ).toThrow();
  expect(() => session.receive("hook/completed", { ...blocked, turnId: "unrelated" })).toThrow();
  expect(() => session.receive("item/started", { item: { type: "commandExecution" } })).toThrow();
  expect(() =>
    session.receive("thread/tokenUsage/updated", { tokenUsage: { total: { totalTokens: 1 } } }),
  ).toThrow();
  expect(() =>
    session.receive("account/rateLimits/updated", {
      rateLimits: { ...allowance, spendControlReached: true },
    }),
  ).toThrow();
  expect(() => session.receive("turn/completed", turn)).toThrow();
});

it("names how realtime ended without logging addresses or speech", () => {
  const ended = (params: Record<string, unknown>) => {
    try {
      connected().receive("thread/realtime/closed", params);
    } catch (failure) {
      return failure;
    }
  };
  expect(ended({ reason: "stopped" })).toMatchObject({
    kind: "realtime",
    method: "thread/realtime/closed",
    detail: "stopped",
  });
  expect(
    ended({ reason: "realtime websocket closed unexpectedly: code=1006 reason=" }),
  ).toMatchObject({
    detail: "withheld, 57 chars: realtime websocket closed unexpectedly, code 1006",
  });
  expect(
    ended({
      reason:
        "stream disconnected: failed to connect realtime websocket: HTTP error: 403 Forbidden",
    }),
  ).toMatchObject({
    detail: "withheld, 84 chars: failed to connect realtime websocket, status 403",
  });
  expect(ended({ reason: "peer 198.51.100.7 left" })).toMatchObject({
    detail: "withheld, 22 chars",
  });
  expect(ended({ reason: "could not parse pick blue" })).toMatchObject({
    detail: "withheld, 25 chars",
  });
});
