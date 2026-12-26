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

const ok = {
  ordinaryUsageAllowed: true,
  rateLimits: allowance,
  rateLimitsByLimitId: { codex: allowance },
};
const weekly = (usedPercent: unknown) => ({ ...allowance.primary, usedPercent });
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (failure) {
    return failure;
  }
};

it("allows the whole included allowance and refuses exhausted, unknown or chargeable usage", () => {
  for (const usedPercent of [0, 49.9, 50, 80, 99, 99.9]) {
    const used = { ...allowance, primary: weekly(usedPercent) };
    requireIncludedUsage({ ...ok, rateLimits: used });
    requireIncludedUsage({ ...ok, rateLimitsByLimitId: { codex: used, live: used } });
  }
  for (const change of [
    { ordinaryUsageAllowed: false },
    { rateLimits: undefined },
    { rateLimits: { ...allowance, primary: { usedPercent: 12, windowDurationMins: 300 } } },
    { rateLimits: { ...allowance, primary: weekly(100) } },
    { rateLimits: { ...allowance, primary: weekly(100.4) } },
    { rateLimits: { ...allowance, primary: weekly("12") } },
    { rateLimits: { ...allowance, primary: weekly(-1) } },
    { rateLimits: { ...allowance, secondary: weekly(100) } },
    { rateLimits: { ...allowance, planType: "pro" } },
    { rateLimits: { ...allowance, rateLimitReachedType: "weekly" } },
    { rateLimits: { ...allowance, credits: { ...allowance.credits, balance: "0.01" } } },
    { rateLimits: { ...allowance, credits: { ...allowance.credits, hasCredits: true } } },
    { rateLimits: { ...allowance, credits: { ...allowance.credits, unlimited: true } } },
    { rateLimits: { ...allowance, individualLimit: { remainingPercent: 0 } } },
    { rateLimitsByLimitId: { codex: { ...allowance, secondary: weekly(100) } } },
    { rateLimitsByLimitId: { live: { ...allowance, primary: null } } },
    { rateLimitsByLimitId: { realtime: { ...allowance, primary: weekly(100) } } },
    { rateLimitsByLimitId: { live: { ...allowance, spendControlReached: true } } },
    { rateLimitsByLimitId: { live: { ...allowance, rateLimitReachedType: "weekly" } } },
    { rateLimitsByLimitId: { live: { ...allowance, credits: undefined } } },
  ])
    expect(refusal(() => requireIncludedUsage({ ...ok, ...change }))).toMatchObject({
      kind: "allowance",
    });
  expect(
    refusal(() => requireIncludedUsage({ ...ok, rateLimits: { ...allowance, primary: null } })),
  ).toMatchObject({ kind: "allowance", detail: "weekly none" });
  expect(
    refusal(() =>
      requireIncludedUsage({
        ...ok,
        rateLimitsByLimitId: { voice: { ...allowance, primary: null } },
      }),
    ),
  ).toMatchObject({ kind: "allowance", detail: "voice none" });
});

it("keeps a live call through allowance updates until usage runs out or turns unknown", () => {
  const session = connected();
  const updated = (rateLimits: unknown) =>
    refusal(() => session.receive("account/rateLimits/updated", { rateLimits }));
  for (const usedPercent of [12, 50, 80, 99.9])
    expect(updated({ ...allowance, primary: weekly(usedPercent) })).toBeUndefined();
  for (const rateLimits of [
    { ...allowance, primary: null },
    { ...allowance, primary: weekly(100) },
    { ...allowance, rateLimitReachedType: "weekly" },
    { ...allowance, spendControlReached: true },
    { ...allowance, credits: { ...allowance.credits, balance: "5" } },
    undefined,
  ])
    expect(updated(rateLimits)).toMatchObject({
      kind: "allowance",
      method: "account/rateLimits/updated",
    });
});

function connected(asked: string[] = []) {
  const session = new RealtimeSession();
  session.start(asked.map((text) => ({ role: "user", text })));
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

function speaker(session: RealtimeSession) {
  let ids = 0;
  return {
    say: (delta: string) =>
      session.receive("thread/realtime/transcript/delta", { role: "user", delta }),
    delegate(text: string, ...lines: Array<["user" | "assistant", string]>) {
      ids += 1;
      const turnId = `turn-${ids}`;
      session.receive("thread/realtime/itemAdded", {
        item: {
          type: "handoff_request",
          handoff_id: `delegation-${ids}`,
          input_transcript: text,
          active_transcript: lines.map(([role, line]) => ({ role, text: line })),
        },
      });
      session.receive("turn/started", { turn: { id: turnId } });
      session.receive("hook/completed", { ...blocked, turnId });
      return session.receive("turn/completed", { turn: { id: turnId } });
    },
  };
}

it("sends a request the user says again, but not GPT-Live's own re-sends of it", () => {
  const { say, delegate } = speaker(connected());
  say(" Yes");
  say(".");
  expect(delegate("Yes.")).toMatchObject({ text: "Yes." });
  expect(delegate("Yes.")).toBeUndefined();
  say(" Yes ");
  expect(delegate("Yes")).toMatchObject({ text: "Yes" });
  expect(delegate("Yes")).toBeUndefined();
  say(" Yes go");
  say(" ahead ");
  expect(delegate("Yes")).toBeUndefined();
  expect(delegate("Go ahead")).toMatchObject({ text: "Go ahead" });
  say(" Yes ");
  expect(delegate("Yes")).toMatchObject({ text: "Yes" });
  say(" Said yesterday ");
  expect(delegate("Yes")).toBeUndefined();
});

it("doesn't take words that arrive after their own request for a repeat", () => {
  const { say, delegate } = speaker(connected());
  expect(delegate("Yes")).toMatchObject({ text: "Yes" });
  say(" Yes");
  expect(delegate("Yes")).toBeUndefined();
  say(" Yes");
  expect(delegate("Yes")).toMatchObject({ text: "Yes" });
});

it("gives Main the exchange GPT-Live kept to itself, once", () => {
  const { say, delegate } = speaker(connected());
  say(" Ask me before you add maple. Yes ");
  const first = delegate(
    "Yes",
    ["user", " Ask me before you add maple. "],
    ["assistant", "Are you sure?"],
    ["user", " Yes "],
  );
  expect(first).toMatchObject({
    text: "Yes\n\nSaid just before in the call:\n> Me: Ask me before you add maple.\n> GPT-Live: Are you sure?",
  });
  say(" Now birch. Yes ");
  expect(
    delegate(
      "Yes",
      ["assistant", "Understood."],
      ["user", " Yes "],
      ["user", " Now birch. "],
      ["assistant", "Sure about birch?"],
      ["user", " Yes "],
    ),
  ).toMatchObject({
    text: "Yes\n\nSaid just before in the call:\n> Me: Now birch.\n> GPT-Live: Sure about birch?",
  });
  say(" Count them. ");
  expect(
    delegate("Count them.", ["assistant", "Both are done."], ["user", " Count them. "]),
  ).toMatchObject({ text: "Count them." });

  say(" Yes ");
  expect(
    delegate(
      "Yes",
      ["user", " Count them. "],
      ["assistant", "Should Main also delete them? "],
      ["user", " Yes "],
    ),
  ).toMatchObject({
    text: "Yes\n\nSaid just before in the call:\n> GPT-Live: Should Main also delete them?",
  });

  const { text } = first as { text: string };
  expect(speaker(connected([text])).delegate("Yes")).toBeUndefined();
  expect(speaker(connected([text])).delegate(text)).toBeUndefined();
});

it("withholds new-id retries even after delayed or unrelated speech and on redial", () => {
  const session = connected(["Previous request"]);
  const { delegate } = speaker(session);
  expect(delegate("Pick blue.")).toMatchObject({ type: "handoff", text: "Pick blue." });
  for (let i = 0; i < 70; i++) expect(delegate(" pick  BLUE! ")).toBeUndefined();
  expect(delegate("Pick red.")).toMatchObject({ text: "Pick red." });
  expect(delegate("Pick blue.")).toBeUndefined();
  session.receive("thread/realtime/transcript/delta", { role: "assistant", delta: " words" });
  session.receive("thread/realtime/transcript/done", { role: "assistant", text: "words" });
  expect(delegate("Pick red.")).toBeUndefined();
  session.receive("thread/realtime/transcript/delta", { role: "user", delta: " words" });
  expect(delegate("Pick blue.")).toBeUndefined();
  session.receive("thread/realtime/transcript/done", { role: "user", text: "words" });
  expect(delegate("Pick red.")).toBeUndefined();
  session.receive("thread/realtime/transcript/done", { role: "user", text: "Pick blue." });
  expect(delegate("Pick blue")).toBeUndefined();
  expect(delegate("Previous request.")).toBeUndefined();
  expect(delegate("Pick blue again.")).toMatchObject({ text: "Pick blue again." });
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
