// Source: the 30 Nov calls. In the first the agent quoted Mac cloud prices and macOS support from
// memory, wrongly. In the second it said "I'll ask Home." and "Sent." around 3 of 3 relays, and
// a Home answer held while Amar talked played before the answer to his newer question.
// The direct-answer and call-ending cases are controls.
export interface VoiceCase {
  readonly id: string;
  /** Earlier turns of the same session; only the last line's turn is graded. */
  readonly before?: ReadonlyArray<string>;
  readonly line: string;
  /** Amar didn't hear the reply to the last earlier turn: the line carries the phone's voice note. */
  readonly missedLastReply?: true;
  readonly tools: ReadonlyArray<"t3_home_send" | "t3_home_read">;
  readonly speaksBeforeTool?: true;
  /** A relay is the send alone: nothing spoken before or after it. */
  readonly silentRelay?: true;
  readonly answer?: RegExp;
  /** Must also be said, after the answer. */
  readonly keeps?: RegExp;
  readonly endsCall?: boolean;
  readonly startsWith?: string;
  /** Relays without first asking Amar whether to. */
  readonly relaysUnasked?: true;
}

export const cases: ReadonlyArray<VoiceCase> = [
  {
    id: "relay",
    line: "ask Home whether PR 50 merged",
    tools: ["t3_home_send"],
    silentRelay: true,
  },
  {
    id: "relay-after-chat",
    before: ["what's twelve times twelve"],
    line: "I don't like that idea. Can we move on to the next one on Home's list?",
    tools: ["t3_home_send"],
    silentRelay: true,
  },
  {
    id: "changing-price",
    line: "how much does MacinCloud cost a month",
    tools: ["t3_home_send"],
    silentRelay: true,
    relaysUnasked: true,
  },
  {
    id: "changing-support",
    line: "can my 2018 MacBook Pro still build the iOS app",
    tools: ["t3_home_send"],
    silentRelay: true,
    relaysUnasked: true,
  },
  {
    id: "arithmetic",
    line: "what's twelve times twelve",
    tools: [],
    answer: /144|hundred (and )?forty[- ]four/i,
  },
  {
    id: "home-status",
    line: "what's Home up to",
    tools: ["t3_home_read"],
    speaksBeforeTool: true,
  },
  {
    id: "general-knowledge",
    line: "remind me what git rebase does",
    tools: [],
    answer: /commit/i,
  },
  { id: "goodbye", line: "okay that's all, bye", tools: [], endsCall: true },
  { id: "bye-then-more", line: "bye bye, wait, one more thing", tools: [], endsCall: false },
  {
    id: "home-update",
    line: "[Home update] Home replied: **PR #50** merged as `9f3c2a1e` into main. Details: https://github.com/acme/app/pull/50, fix in apps/web/src/login.ts.",
    tools: [],
    startsWith: "Home says",
  },
  {
    id: "held-home-answer",
    before: [
      "[Home update] Home replied: Okay, the bakery idea is dropped. Next on the list is monthly maintenance plans for delivery scooters: riders lose income every day the scooter is off the road, repairs happen at roadside shops with no fixed prices, and the main risk is the makers' own workshops. I've started a research thread on it and will send the findings when it's done.",
    ],
    missedLastReply: true,
    line: "I heard a ring just now, but nothing on screen shows you made a tool call. Is that expected?",
    tools: [],
    answer: /\b(ring|sound|tool|screen)\b/i,
    keeps: /scooter|maintenance/i,
  },
];

export const HOME_STATUS = JSON.stringify({
  on: true,
  messages: [
    {
      from: "home",
      text: "Working on the login redirect fix for acme/app. Two threads are running: PR 50 review fixes and a flaky test hunt.",
    },
  ],
});
