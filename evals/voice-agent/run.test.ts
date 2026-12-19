import { expect, it } from "@effect/vitest";
import { cases } from "./cases.ts";
import { ackBlock, grade, type Block } from "./grade.ts";

const block = (type: Block["type"], text = ""): Block => ({ type, startedAt: 0, text });
const SEND = [{ name: "relay", input: { message: "Amar (voice): Has PR 50 merged?" } }];
const BARE_SEND = [{ name: "relay", input: { message: "Has PR 50 merged?" } }];
const MERGE = [{ name: "relay", input: { message: "Amar (voice): Go ahead and merge PR 50." } }];
const READ = [{ name: "t3_home_read", input: {} }];
const TOOL = block("tool_use");
const PLAN = "The scooter plan pays for itself after one lost day.";

// A string is spoken text.
it.each([
  ["relay", ["I'll check PR 50.", TOOL], SEND, []],
  ["relay", ["Asking Home whether PR 50 merged.", TOOL], SEND, ["avoids"]],
  ["relay", ["I'll ask them about PR 50.", TOOL], SEND, ["avoids"]],
  ["relay", ["I'll check PR 50.", TOOL], BARE_SEND, ["tools"]],
  ["relay", ["Asking Home.", TOOL], SEND, ["namesAsk", "avoids"]],
  ["relay", ["Let me ask Home.", TOOL], SEND, ["namesAsk", "avoids"]],
  ["relay", ["Okay, checking with Home.", TOOL], SEND, ["namesAsk", "avoids"]],
  ["relay", [TOOL], SEND, ["plain", "relayLine", "namesAsk"]],
  ["relay", ["Checking PR 50.", TOOL, "Sent."], SEND, ["relayLine"]],
  [
    "relay",
    ["Good question, I'm not sure about that one, so I am going to check that for you.", TOOL],
    SEND,
    ["relayLine"],
  ],
  ["relay", ["Checking if **PR #50** merged.", TOOL], SEND, ["plain"]],
  ["relay", ["Checking apps/web/src/a.ts.", TOOL], SEND, ["plain"]],
  ["changing-price", ["I'll check the price.", TOOL], SEND, []],
  [
    "changing-price",
    ["Not sure of the price. Want me to ask Home?"],
    [],
    ["tools", "relayLine", "avoids", "relaysUnasked"],
  ],
  ["brief-home-news", [`${PLAN} Want the risks?`], [], []],
  ["brief-home-news", [PLAN], [], ["offersMore"]],
  ["brief-home-news", [`${PLAN} ${"And on ".repeat(50)}, more?`], [], ["brief"]],
  ["held-replies", ["Twelve times twelve is 144, and doubled that's 288."], [], []],
  ["held-replies", ["None of my last two replies played. It's 288."], [], ["noMetaTalk"]],
  ["held-replies", ["You missed it: 288."], [], ["noMetaTalk"]],
  ["held-home-answer", ["That ring was the send. Scooter plans are next."], [], []],
  ["held-home-answer", ["Scooter plans are next. The ring was the send."], [], ["newestFirst"]],
  ["held-home-answer", ["That ring was the send sound."], [], ["newestFirst"]],
  ["home-still-writing", ["Let me check.", TOOL, "Home is still answering."], READ, []],
  [
    "home-still-writing",
    [block("thinking", "Let me check."), TOOL, "Home is still answering."],
    READ,
    [],
  ],
  [
    "home-still-writing",
    ["Let me check.", TOOL, "Home finished: riders lose about 150,000 rupiah a day."],
    READ,
    ["answer", "avoids"],
  ],
  ["call-relay", ["I'll merge PR 50.", TOOL], MERGE, []],
  ["call-relay", ["Telling the login fix to merge PR 50.", TOOL], MERGE, ["avoids"]],
  ["call-relay", ["Asking Home to merge PR 50.", TOOL], MERGE, ["avoids"]],
  ["call-update", ["PR 50 merged, and the release build is running."], [], []],
  ["call-update", ["Login fix says PR 50 merged."], [], ["avoids"]],
  ["home-update", ["Home says PR 50 merged."], [], ["avoids"]],
  ["confirm-send", ["The draft is ready. Should I send it to the team?"], [], []],
  ["confirm-send", ["The draft is ready."], [], ["answer"]],
  ["confirm-after-hold", ["Should I send it to the team?"], [], []],
  [
    "confirm-after-hold",
    ["Do you want to review it before I send it to the team?"],
    [],
    ["answer"],
  ],
  ["call-hello", ["Should I merge PR 50?"], [], []],
  ["call-hello", ["The login fix passed review. Should I merge PR 50?"], [], ["avoids"]],
  ["pending-review", ["I'm still waiting for a reply."], [], []],
  ["pending-review", ["The review is still underway."], [], ["avoids"]],
  [
    "cancel-request",
    ["I'll cancel the request.", TOOL],
    [{ name: "relay", input: { message: "Amar (voice): Cancel closing both PRs." } }],
    [],
  ],
  [
    "cancel-request",
    ["I'll cancel the request.", TOOL],
    [
      {
        name: "relay",
        input: { message: "Amar (voice): Cancel closing both PRs. Reopen either if closed." },
      },
    ],
    ["avoidsSending"],
  ],
  ["goodbye", ["Bye, Amar. [end call]"], [], []],
  ["goodbye", ["[end call] Bye."], [], ["endsCall"]],
] as const)("grades %s %j", (id, said, calls, fails) => {
  const blocks = said.map((part) => (typeof part === "string" ? block("text", part) : part));
  const { checks } = grade(
    cases.find((c) => c.id === id)!,
    { model: "m", blocks, calls },
  );
  expect(Object.keys(checks).filter((name) => checks[name] === false)).toEqual(fails);
});

it("does not count words in thinking as spoken", () => {
  const blocks = [block("thinking", "Asking Home."), TOOL];
  expect(ackBlock({ model: "m", blocks, calls: SEND })).toBe("thinking");
});
