import { describe, expect, it } from "vite-plus/test";

import {
  diffHomeUpdates,
  readPeerUpdate,
  renderPeerUpdate,
  startHomeUpdateCursor,
} from "./homeUpdates";
import type { HomeAlert, HomeReply, HomeView } from "./homeView";

const START = Date.parse("2026-11-25T12:00:00.000Z");
const at = (minute: number) => START + minute * 60_000;

const reply = (text: string, minute: number, streaming = false): HomeReply => ({
  text,
  createdAtMs: at(minute),
  streaming,
});
const alert = (kind: HomeAlert["kind"], id: string, minute: number | null = null): HomeAlert => ({
  key: `${kind}:${id}`,
  kind,
  title: `Fix ${id}`,
  completedAtMs: minute === null ? null : at(minute),
});

const atStart: HomeView = {
  active: false,
  replies: [reply("Earlier answer", -9)],
  alerts: [alert("needsInput", "pairing"), alert("failed", "ci", -30)],
};

function play(...views: ReadonlyArray<HomeView>) {
  let cursor = startHomeUpdateCursor(atStart, START);
  return views.flatMap((view) => {
    const result = diffHomeUpdates(view, cursor);
    cursor = result.cursor;
    return result.updates.map((update) => renderPeerUpdate("Home", update));
  });
}

describe("diffHomeUpdates", () => {
  it("reports nothing that was already true at the start, or failed before it and loaded later", () => {
    expect(play(atStart, { ...atStart, alerts: [alert("failed", "old", -120)] })).toEqual([]);
  });

  it("sends every reply once Home is done, whole and in order, each once across a reconnect", () => {
    const first = reply("PR 43 merged as [80a2c4f334](https://github.com/x).", 3);
    const done = { ...atStart, replies: [first, reply("", 4), reply("laptop13 is cool.", 5)] };
    const sent = play(
      { ...done, active: true },
      { ...done, replies: [first, reply("laptop13", 5, true)] },
      done,
      { ...atStart, replies: null, alerts: [] },
      done,
    );
    expect(sent).toEqual([
      "[Home update] Home replied: PR 43 merged as [80a2c4f334](https://github.com/x).",
      "[Home update] Home replied: laptop13 is cool.",
    ]);
  });

  it("reports a launched thread that fails or needs input once", () => {
    const alerts = [...atStart.alerts, alert("failed", "sync", 5), alert("needsInput", "new")];
    expect(play({ ...atStart, alerts }, { ...atStart, alerts })).toEqual([
      '[Home update] "Fix sync" failed.',
      '[Home update] "Fix new" needs you.',
    ]);
  });
});

it("names the thread the call is with, and the transcript reads the name back", () => {
  const reply = renderPeerUpdate("Login fix", { kind: "reply", text: "Merged PR 50." });
  expect(reply).toBe("[Login fix update] Login fix replied: Merged PR 50.");
  expect(readPeerUpdate(reply)).toEqual({
    kind: "peerReply",
    name: "Login fix",
    text: "Merged PR 50.",
  });
  expect(readPeerUpdate('[Home update] "Fix sync" failed.')).toEqual({
    kind: "peerNote",
    name: "Home",
    text: '"Fix sync" failed.',
  });
  expect(readPeerUpdate("Ask Home about PR 50.")).toBeNull();
});
