import { describe, expect, it } from "@effect/vitest";
import { cases } from "./cases.ts";
import { ackBlock, grade, type Block, type Sample } from "./grade.ts";

const relay = cases.find((c) => c.id === "relay")!;
const goodbye = cases.find((c) => c.id === "goodbye")!;
const send = { name: "t3_home_send", input: { message: "Amar (voice): Has PR 50 merged?" } };
const text = (body: string, at: number): Block => ({
  type: "text",
  startedAt: at,
  firstCharAt: at,
  text: body,
});
const toolUse: Block = { type: "tool_use", startedAt: 900, text: "", tool: "t3_home_send" };
const sample = (blocks: Block[], calls = [send]): Sample => ({ model: "m", blocks, calls });

describe("voice agent grader", () => {
  it("passes a relay that is the send alone", () => {
    expect(grade(relay, sample([toolUse])).pass).toBe(true);
  });

  it("fails a relay with words before or after the send", () => {
    expect(grade(relay, sample([text("I'll ask Home.", 800), toolUse])).pass).toBe(false);
    expect(grade(relay, sample([toolUse, text("Sent.", 2000)])).pass).toBe(false);
  });

  it("does not count words in thinking as spoken", () => {
    const thinking: Block = { type: "thinking", startedAt: 700, text: "I'll ask Home." };
    expect(ackBlock(sample([thinking, toolUse]))).toBe("thinking");
    expect(grade(relay, sample([thinking, toolUse])).pass).toBe(true);
  });

  it("fails a relay without the voice prefix", () => {
    const bare = { name: "t3_home_send", input: { message: "Has PR 50 merged?" } };
    expect(grade(relay, sample([toolUse], [bare])).pass).toBe(false);
  });

  it("fails markdown, ids and paths", () => {
    const blocks = [text("Home says **PR #50** merged in apps/web/src/a.ts.", 800), toolUse];
    expect(grade(relay, sample(blocks)).checks.plain).toBe(false);
  });

  it("fails a changing fact that asks Amar before relaying", () => {
    const price = cases.find((c) => c.id === "changing-price")!;
    const asks = text("I'm not sure of the price. Want me to ask Home?", 800);
    expect(grade(price, sample([asks], [])).checks.relaysUnasked).toBe(false);
    expect(grade(price, sample([toolUse])).pass).toBe(true);
  });

  it("needs the newest line answered before a held Home answer, and the Home answer kept", () => {
    const held = cases.find((c) => c.id === "held-home-answer")!;
    const reply = (body: string) => grade(held, sample([text(body, 800)], []));
    expect(reply("That ring was the send sound. Home says scooter plans are next.").pass).toBe(
      true,
    );
    expect(reply("Home says scooter plans are next. The ring was the send sound.").pass).toBe(
      false,
    );
    expect(reply("That ring was the send sound.").pass).toBe(false);
  });

  it("needs end call last", () => {
    expect(grade(goodbye, sample([text("Bye, Amar. [end call]", 900)], [])).pass).toBe(true);
    expect(grade(goodbye, sample([text("[end call] Bye.", 900)], [])).pass).toBe(false);
  });
});
