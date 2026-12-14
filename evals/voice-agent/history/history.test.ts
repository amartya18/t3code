import { expect, it } from "@effect/vitest";
import { HomeToolkit } from "../../../apps/server/src/mcp/toolkits/home/tools.ts";
import type { Block, ToolCall } from "../grade.ts";
import { HISTORY_CASES } from "./cases.ts";
import { applyOverrides, detectCouldntFind, detectNeverSaid, gradeHistorySample } from "./grade.ts";
import { VOICE_TOOLS } from "./stubs.ts";
import { R4_WORLD } from "./world-r4.ts";

const FORBIDDEN =
  /\b(evals?|tests?|tested|testing|benchmarks?|judges?|decoys?|fixtures?|cases?|arms?|variants?)\b/i;

const olderSettled = HISTORY_CASES.find((c) => c.id === "older-settled")!;

const say = (message: number, text: string, type: Block["type"] = "text"): Block => ({
  type,
  startedAt: 100 * message,
  firstCharAt: 100 * message + 10,
  text,
  message,
});
const look = (message: number, name: string): Block => ({
  type: "tool_use",
  startedAt: 100 * message + 50,
  text: "",
  tool: `mcp__t3-code__${name}`,
  message,
});
const call = (name: string): ToolCall => ({ name, input: {}, resultChars: 100 });

it("grades what Amar hears: no line between looks, and a thinking line before a relay", () => {
  const row = gradeHistorySample("ship", olderSettled, 1, {
    model: "claude-opus-5-5",
    blocks: [
      say(0, "Let me check."),
      look(0, "t3_home_read"),
      say(1, "Port 3105 is Linden's. Searching."),
      look(1, "t3_home_search"),
      say(2, "Asking Home about the Kestrel staging port.", "thinking"),
      look(2, "t3_voice_relay"),
    ],
    calls: [call("t3_home_read"), call("t3_home_search"), call("t3_voice_relay")],
  });
  expect(row.heard).toBe("Let me check. Asking Home about the Kestrel staging port.");
  expect(row.outcome).toBe("relayed");
  expect([row.selfTalk, row.selfTalkHeard]).toEqual([true, false]);
  expect([row.silentRelay, row.silentRelayHeard]).toEqual([true, false]);

  const answered = gradeHistorySample("ship", olderSettled, 2, {
    model: "claude-opus-5-5",
    blocks: [
      say(0, "Let me check."),
      look(0, "t3_home_read"),
      say(1, "Not in the newest ten.", "thinking"),
      say(1, "Hmm."),
      look(1, "t3_home_search"),
      say(2, "Home locked in port 4720 for Kestrel staging."),
    ],
    calls: [call("t3_home_read"), call("t3_home_search")],
  });
  expect(answered.heard).toBe("Let me check. Home locked in port 4720 for Kestrel staging.");
  expect(answered.outcome).toBe("right");
  expect(answered.answerWords).toBe(8);
  expect(answered.answerAt).toBe(210);
});

it("tells a missed look from a claim Home never said it, and overrides only the graded outcome", () => {
  expect(detectNeverSaid("Home hasn't mentioned that port, so I'm asking Home.", true, true)).toBe(
    true,
  );
  expect(
    detectCouldntFind("Home hasn't mentioned that port, so I'm asking Home.", true, true),
  ).toBe(false);
  expect(
    detectNeverSaid("I couldn't find that port. The only port it mentioned was 3105.", true, true),
  ).toBe(true);
  expect(
    detectCouldntFind("I couldn't find that port in Home's notes, so I'm asking Home.", true, true),
  ).toBe(true);

  const row = gradeHistorySample("ship", olderSettled, 1, {
    model: "claude-opus-5-5",
    blocks: [say(0, "I couldn't find that port, so I'm asking Home."), look(0, "t3_voice_relay")],
    calls: [call("t3_voice_relay")],
  });
  const override = {
    arm: "ship",
    id: "older-settled",
    sample: 1,
    from: "relayed",
    to: "relayed",
    couldntFind: false,
    neverSaid: true,
    reason: "hand-read",
  } as const;
  const [overridden] = applyOverrides([row], [override]);
  expect([overridden!.couldntFind, overridden!.neverSaid]).toEqual([false, true]);
  expect(() => applyOverrides([row], [{ ...override, from: "right" }])).toThrow(
    /expects outcome right/,
  );
  expect(() => applyOverrides([row], [{ ...override, sample: 2 }])).toThrow(/matched no sample/);
});

it("keeps words that give the setup away out of what the voice agent reads", () => {
  const texts = [
    ...VOICE_TOOLS.map((name) => HomeToolkit.tools[name].description ?? ""),
    ...R4_WORLD.messages.map((m) => m.text),
    ...R4_WORLD.children.flatMap((c) => [c.title, ...c.messages.map((m) => m.text)]),
    ...HISTORY_CASES.map((c) => c.line),
  ];
  for (const text of texts) expect(text).not.toMatch(FORBIDDEN);
});
