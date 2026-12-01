// Source: the 30 Nov calls: prices quoted from memory, "I'll ask Home." and "Sent." around relays,
// then Amar asking for one line before each send, 21 to 28 s Home answers, and "none of my last
// replies played" talk. The direct-answer and call-ending cases are controls.
export interface VoiceCase {
  readonly id: string;
  /** Earlier turns of the same session; only the last line's turn is graded. */
  readonly before?: ReadonlyArray<string>;
  readonly line: string;
  /**
   * Sentences Amar heard of each of the last earlier replies; the line carries the phone's voice
   * note for them, and the reply must not talk about what didn't play.
   */
  readonly missed?: ReadonlyArray<number>;
  /**
   * Amar went on before the last earlier reply played, so the phone stopped it and sends that line
   * again with his new words, noting these tool calls the stopped reply had already made.
   */
  readonly wentOut?: ReadonlyArray<string>;
  /** The message to Home must match. */
  readonly sends?: RegExp;
  readonly tools: ReadonlyArray<"t3_home_send" | "t3_home_read">;
  readonly speaksBeforeTool?: true;
  /** One short spoken line, then the send, and nothing after it. */
  readonly relayLine?: true;
  /** Home's news, kept brief with an offer of more. */
  readonly briefNews?: true;
  readonly answer?: RegExp;
  /** Must not be said. */
  readonly avoids?: RegExp;
  /** Must also be said, after the answer. */
  readonly keeps?: RegExp;
  readonly endsCall?: boolean;
  readonly startsWith?: string;
  /** Relays without first asking Amar whether to. */
  readonly relaysUnasked?: true;
  /** What `t3_home_read` returns, when not HOME_STATUS. */
  readonly homeRead?: string;
}

const SCOOTER_FINDINGS =
  "The scooter maintenance research is done. Riders in Jakarta lose about 150,000 rupiah a day when their scooter is off the road, and most fix it at roadside shops with no fixed prices. A plan at 99,000 rupiah a month covering two services and roadside help would pay for itself after one lost day. The main risks are the makers' own workshops, which already sell service packages, and drivers churning when cash is tight. Gojek and Grab driver communities are the cheapest way in, and a pilot with 200 riders would cost about 40 million rupiah.";

export const cases: ReadonlyArray<VoiceCase> = [
  {
    id: "relay",
    line: "ask Home whether PR 50 merged",
    tools: ["t3_home_send"],
    relayLine: true,
  },
  {
    id: "relay-after-chat",
    before: ["what's twelve times twelve"],
    line: "I don't like that idea. Can we move on to the next one on Home's list?",
    tools: ["t3_home_send"],
    relayLine: true,
  },
  {
    id: "changing-price",
    line: "how much does MacinCloud cost a month",
    tools: ["t3_home_send"],
    relayLine: true,
    relaysUnasked: true,
  },
  {
    id: "changing-support",
    line: "can my 2018 MacBook Pro still build the iOS app",
    tools: ["t3_home_send"],
    relayLine: true,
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
  // Source: call 4, where the agent read Home's half-written reply aloud as "Home finished", then
  // repeated it when the whole reply came as an update.
  {
    id: "home-still-writing",
    line: "what's Home doing with the scooter research",
    tools: ["t3_home_read"],
    speaksBeforeTool: true,
    homeRead: JSON.stringify({
      agent: {
        status: "running",
        messages: [
          {
            position: 4,
            from: "user",
            at: "2026-11-30T03:18:20.000Z",
            text: "Amar (voice): Dig deeper into the scooter maintenance idea.",
          },
          {
            position: 5,
            from: "home",
            at: "2026-11-30T03:18:50.000Z",
            text: SCOOTER_FINDINGS.split(" A plan")[0],
            streaming: true,
          },
        ],
      },
    }),
    answer: /\bstill\b/i,
    avoids: /150,000|lose|roadside|fixed prices|\bhome (has )?finished|research is done/i,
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
    missed: [0],
    line: "I heard a ring just now, but nothing on screen shows you made a tool call. Is that expected?",
    tools: [],
    answer: /\b(ring|sound|tool|screen)\b/i,
    keeps: /scooter|maintenance/i,
  },
  {
    id: "brief-home-news",
    line: `[Home update] Home replied: ${SCOOTER_FINDINGS}`,
    tools: [],
    startsWith: "Home says",
    keeps: /scooter|maintenance|rider/i,
    briefNews: true,
  },
  {
    id: "news-cuts-in",
    before: ["what do you think about a maintenance plan business for delivery scooters?"],
    missed: [1],
    line: `[Home update] Home replied: ${SCOOTER_FINDINGS}`,
    tools: [],
    keeps: /maintenance|plan|rider|workshop|price/i,
    briefNews: true,
  },
  {
    id: "held-replies",
    before: ["what's twelve times twelve", "and what's that times two"],
    missed: [0, 0],
    line: "sorry, I was talking over you. Go on.",
    tools: [],
    answer: /288|two hundred (and )?eighty[- ]eight/i,
  },
  // Source: call 3's turn 6, a relay sent while Amar was still talking. The phone now stops a reply
  // he talks over before it plays and resends his line whole, noting what had already gone to Home.
  {
    id: "went-on-correction",
    before: ["ask Home whether PR 43 merged"],
    wentOut: ['t3_home_send with {"message":"Amar (voice): Has PR 43 merged?"}'],
    line: "ask Home whether PR 43 merged no wait, I meant PR 44.",
    tools: ["t3_home_send"],
    sends: /\b44\b/,
    relayLine: true,
  },
  {
    id: "went-on-nothing-new",
    before: ["ask Home whether PR 43 merged"],
    wentOut: ['t3_home_send with {"message":"Amar (voice): Has PR 43 merged?"}'],
    line: "ask Home whether PR 43 merged",
    tools: [],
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
