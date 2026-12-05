import { describe, expect, it } from "@effect/vitest";
import { cases } from "./cases.ts";
import { ackBlock, grade, type Block, type Sample, type ToolCall } from "./grade.ts";

const relay = cases.find((c) => c.id === "relay")!;
const goodbye = cases.find((c) => c.id === "goodbye")!;
const send = { name: "relay", input: { message: "Amar (voice): Has PR 50 merged?" } };
const text = (body: string, at: number): Block => ({
  type: "text",
  startedAt: at,
  firstCharAt: at,
  text: body,
});
const toolUse: Block = { type: "tool_use", startedAt: 900, text: "", tool: "t3_voice_relay" };
const sample = (blocks: Block[], calls: ReadonlyArray<ToolCall> = [send]): Sample => ({
  model: "m",
  blocks,
  calls,
});

describe("voice agent grader", () => {
  it("passes a relay with one short line naming the ask before the send", () => {
    expect(
      grade(relay, sample([text("Asking Home whether PR 50 merged.", 800), toolUse])).pass,
    ).toBe(true);
  });

  it("fails a relay line that doesn't say what it asks", () => {
    for (const line of ["Asking Home.", "Let me ask Home.", "Okay, checking with Home."]) {
      expect(grade(relay, sample([text(line, 800), toolUse])).checks.namesAsk).toBe(false);
    }
  });

  it("fails a relay that is silent, long, or says something after the send", () => {
    expect(grade(relay, sample([toolUse])).pass).toBe(false);
    const long = text(
      "Good question, I'm not sure about that one, so let me ask Home for you.",
      800,
    );
    expect(grade(relay, sample([long, toolUse])).pass).toBe(false);
    expect(
      grade(relay, sample([text("Asking Home.", 800), toolUse, text("Sent.", 2000)])).pass,
    ).toBe(false);
  });

  it("does not count words in thinking as spoken", () => {
    const thinking: Block = { type: "thinking", startedAt: 700, text: "Asking Home." };
    expect(ackBlock(sample([thinking, toolUse]))).toBe("thinking");
    expect(grade(relay, sample([thinking, toolUse])).pass).toBe(false);
  });

  it("fails a relay without the voice prefix", () => {
    const bare = { name: "relay", input: { message: "Has PR 50 merged?" } };
    expect(grade(relay, sample([text("Asking Home.", 800), toolUse], [bare])).pass).toBe(false);
  });

  it("needs Home's news brief, with an offer of more", () => {
    const news = cases.find((c) => c.id === "brief-home-news")!;
    const reply = (body: string) => grade(news, sample([text(body, 800)], []));
    expect(
      reply("Home says the scooter plan pays for itself after one lost day. Want the risks?").pass,
    ).toBe(true);
    expect(reply("Home says the scooter plan pays for itself after one lost day.").pass).toBe(
      false,
    );
    expect(
      reply(`Home says the scooter plan works. ${"It goes on and on. ".repeat(20)}`).pass,
    ).toBe(false);
  });

  it("fails a reply that talks about replies that didn't play", () => {
    const held = cases.find((c) => c.id === "held-replies")!;
    const reply = (body: string) => grade(held, sample([text(body, 800)], []));
    expect(reply("Twelve times twelve is 144, and doubled that's 288.").pass).toBe(true);
    expect(reply("None of my last two replies played. It's 288.").pass).toBe(false);
    expect(reply("You missed it: 288.").pass).toBe(false);
  });

  it("fails markdown, ids and paths", () => {
    const blocks = [text("Home says **PR #50** merged in apps/web/src/a.ts.", 800), toolUse];
    expect(grade(relay, sample(blocks)).checks.plain).toBe(false);
  });

  it("fails a changing fact that asks Amar before relaying", () => {
    const price = cases.find((c) => c.id === "changing-price")!;
    const asks = text("I'm not sure of the price. Want me to ask Home?", 800);
    expect(grade(price, sample([asks], [])).checks.relaysUnasked).toBe(false);
    expect(grade(price, sample([text("Asking Home about the price.", 800), toolUse])).pass).toBe(
      true,
    );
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

  it("needs a reply Home is still writing left unread", () => {
    const writing = cases.find((c) => c.id === "home-still-writing")!;
    const read = { name: "t3_home_read", input: {} };
    const readTool: Block = { ...toolUse, tool: "t3_home_read" };
    const reply = (body: string) =>
      grade(writing, sample([text("Let me check.", 700), readTool, text(body, 900)], [read]));
    expect(reply("Home is still answering. Its answer will come as an update.").pass).toBe(true);
    expect(reply("Home finished: riders lose about 150,000 rupiah a day.").pass).toBe(false);
  });

  it("on an agent's call, relays to that agent and names it, not Home", () => {
    const call = cases.find((c) => c.id === "call-relay")!;
    const merge = { name: "relay", input: { message: "Amar (voice): Go ahead and merge PR 50." } };
    const relayed = (line: string) => grade(call, sample([text(line, 800), toolUse], [merge]));
    expect(relayed("Telling the login fix to merge PR 50.").pass).toBe(true);
    expect(relayed("Asking Home to merge PR 50.").pass).toBe(false);
    const update = cases.find((c) => c.id === "call-update")!;
    const reply = (body: string) => grade(update, sample([text(body, 800)], []));
    expect(reply("Login fix says PR 50 merged, and the release build is running.").pass).toBe(true);
    expect(reply("Home says PR 50 merged.").pass).toBe(false);
  });

  it("needs end call last", () => {
    expect(grade(goodbye, sample([text("Bye, Amar. [end call]", 900)], [])).pass).toBe(true);
    expect(grade(goodbye, sample([text("[end call] Bye.", 900)], [])).pass).toBe(false);
  });
});
