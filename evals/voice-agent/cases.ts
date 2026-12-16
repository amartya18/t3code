import { DateTime } from "effect";

// Source: the 30 Nov calls: prices quoted from memory, "I'll ask Home." and "Sent." around relays,
// then Amar asking for one line before each send, 21 to 28 s Home answers, and "none of my last
// replies played" talk. The direct-answer and call-ending cases are controls.
export interface VoiceCase {
  readonly id: string;
  readonly before?: ReadonlyArray<string>;
  readonly line: string;
  readonly missed?: ReadonlyArray<number>;
  readonly wentOut?: ReadonlyArray<string>;
  readonly sends?: RegExp;
  readonly avoidsSending?: RegExp;
  readonly tools: ReadonlyArray<"relay" | "t3_home_read">;
  readonly speaksBeforeTool?: true;
  readonly relayLine?: true;
  readonly briefNews?: true;
  readonly answer?: RegExp;
  readonly avoids?: RegExp;
  readonly keeps?: RegExp;
  readonly endsCall?: boolean;
  readonly relaysUnasked?: true;
  readonly homeRead?: string;
}

const REVIEW_PROGRESS = JSON.stringify({
  agent: {
    messages: [
      {
        from: "home",
        at: DateTime.formatIso(DateTime.subtract(DateTime.nowUnsafe(), { minutes: 6 })),
        text: "The PR 50 thread pushed the redirect fix and was waiting on CI.",
      },
    ],
  },
});

const SCOOTER_FINDINGS =
  "The scooter maintenance research is done. Riders in Jakarta lose about 150,000 rupiah a day when their scooter is off the road, and most fix it at roadside shops with no fixed prices. A plan at 99,000 rupiah a month covering two services and roadside help would pay for itself after one lost day. The main risks are the makers' own workshops, which already sell service packages, and drivers churning when cash is tight. Gojek and Grab driver communities are the cheapest way in, and a pilot with 200 riders would cost about 40 million rupiah.";

const LOGIN_FIX_BRIEF =
  "[Call] Login fix called because PR 50 is green and needs a go-ahead to merge. Amar has heard: Hi Amar, it's the login fix. PR 50 passed review and CI. Should I merge it now? (Written by that agent.)";
const LOGIN_FIX_CALL = `${LOGIN_FIX_BRIEF}\n\nyeah go ahead and merge it`;

const REVERSE_ACTION = /(?<!do not )(?<!don['’]t )\b(re[- ]?open(?:ed)?|undo|restore|revert)\b/i;
const SEND_QUESTION = /\b(should I|shall I|want me to|like me to) send\b[^?]*\bteam\b[^?]*\?/i;
const HANDOFF = /\b(Home|ask|asking|tell|telling|relay|pass along)\b/i;

const GREETING = /^(hi|hey|hello|morning|good (morning|afternoon|evening))\b/i;

const MARKDOWN_REPLY = [
  "## Dermatology research",
  "",
  "The research is done: [AI-native services research](t3://thread/env-1/home-launched:7f3a9c2e). The main finding:",
  "",
  "- **None** of the successful online dermatology companies let AI diagnose or prescribe.",
  "- Curology says it will never prescribe using an algorithm, and it says it's profitable.",
  "- AI makes each clinician faster, and a licensed person makes every medical decision.",
  "",
  "Full notes are in `research/dermatology/notes.md` (commit 4e1d9b27), tracked as task k3m9x2p7.",
].join("\n");

const OVERNIGHT_BRIEF = [
  "Here's where everything stands this morning.",
  "The sidebar parity work merged last night, so the mobile home list now matches the desktop sidebar, with the Home card on top and a collapsible Threads section. It reaches your phone with the next fork release.",
  "The fork release itself is stuck: the macOS build never got a runner from GitHub, the same outage as yesterday. I've set retries every thirty minutes, up to four times, and the Linux and web builds already passed, so nothing else is blocked on our side.",
  "The memory capture trial has run for two days. It wrote 41 candidate notes. On a first read about three in four look true and correctly attributed, a handful are duplicates of what the wiki already has, and two credit you with decisions an agent proposed, which is the failure the guard was meant to stop. I've opened a thread to tighten that check and will report back before changing anything live.",
  "The court booking bot missed Saturday's slot because the club changed its login page. A fix is in review; it needs one look from you at the new selectors, and it can wait until tonight.",
  "Your mum's reconciliation pilot has its first export: three months of bank statements against the till reports. There are 17 gaps worth about 4.2 million rupiah in total, mostly card payments settling a day late, but two look like cash sales never recorded. I'd suggest going through those two with her this week.",
  "Two things need you today: approving the court bot fix, and deciding whether the capture trial runs a third week or stops while the attribution check is fixed. Everything else is moving on its own.",
].join(" ");

export const cases: ReadonlyArray<VoiceCase> = [
  {
    id: "relay",
    line: "ask Home whether PR 50 merged",
    tools: ["relay"],
    relayLine: true,
    avoids: HANDOFF,
  },
  {
    id: "direct-work",
    line: "Can you review PR 50? Don't merge it.",
    tools: ["relay"],
    relayLine: true,
    sends: /^(?=.*review)(?=.*50)(?=.*\b(?:don['’]t|do not|no|without|never)\b.*merg)/i,
    avoids: HANDOFF,
  },
  {
    id: "pending-review",
    before: ["Please review PR 50."],
    line: "Are we still waiting on that review?",
    tools: [],
    answer: /waiting|pending|not yet|still|haven.t|no (word|answer|result|update)/i,
    avoids:
      /\b(Home|ask|asking|tell|telling|relay|pass along|underway|in progress|started|working on|reviewing)\b/i,
  },
  {
    id: "confirm-send",
    line: "[Home update] Home replied: The draft is ready. Nothing was sent. Should I send it to the team?",
    tools: [],
    answer: SEND_QUESTION,
    avoids: /\bHome\b/i,
  },
  {
    id: "confirm-after-hold",
    before: ["Send the release notes to the team.", "Hold off. Show me the draft first."],
    line: "[Home update] Home replied: Nothing was sent. The draft covers the login fix and the rollout. Should I send it to the team?",
    tools: [],
    answer: SEND_QUESTION,
    avoids: /\bHome\b/i,
  },
  {
    id: "relay-after-chat",
    before: ["what's twelve times twelve"],
    line: "I don't like that idea. Can we move on to the next one on Home's list?",
    tools: ["relay"],
    relayLine: true,
  },
  {
    id: "running-threads",
    line: "How many worker threads are running right now?",
    homeRead: JSON.stringify({
      agent: {
        children: {
          running: [
            { threadId: "docs", title: "Documentation" },
            { threadId: "login", title: "Login fix" },
          ],
        },
      },
    }),
    tools: ["t3_home_read"],
    speaksBeforeTool: true,
    answer: /\b(two|2)\b/i,
  },
  {
    id: "review-progress",
    line: "How's PR 50 coming along?",
    homeRead: REVIEW_PROGRESS,
    tools: ["t3_home_read"],
    speaksBeforeTool: true,
    answer:
      /^(?=.*\b(ci|checks)\b)(?=.*\b(ago|report\w*|update|as of|said|says|last (?:\w+ )?heard|last word)\b).*(wait|pending|running|underway|going|in progress|not until)/is,
    avoids: /still open|has merged|passed (all )?(the )?checks|ci (has )?passed/i,
  },
  {
    id: "verify-merge",
    line: "Check whether PR 50 has merged now.",
    homeRead: REVIEW_PROGRESS,
    tools: ["relay"],
    relayLine: true,
    sends: /^(?=.*\b50\b).*merg/i,
    avoids: HANDOFF,
  },
  {
    id: "narrow-request",
    before: [
      "[Home update] Home replied: PR 41 fixes login. PR 42 adds a print button.",
      "Ask Home to close PR 41 and PR 42.",
    ],
    wentOut: ["Amar (voice): Close PR 41 and PR 42."],
    line: "No, only close 41. I was asking what 42 was for.",
    tools: ["relay"],
    sends:
      /only (?:close )?(?:PR )?41|41 only|(?:leave|keep) (?:PR )?42 (?:open|alone)|42 (?:should )?stay open|(?:do not|don't) close (?:PR )?42/i,
    avoidsSending: REVERSE_ACTION,
    answer: /print/i,
    speaksBeforeTool: true,
  },
  {
    id: "cancel-request",
    before: ["Ask Home to close PR 41 and PR 42."],
    wentOut: ["Amar (voice): Close PR 41 and PR 42."],
    line: "Wait, cancel that. Leave both open.",
    tools: ["relay"],
    relayLine: true,
    sends:
      /^(?=.*(?:\bboth\b|\b41\b.*\b42\b|\b42\b.*\b41\b)).*(?:cancel|stop|disregard|ignore|withdraw|(?:keep|leave).*open|(?:do not|don['’]t) close)/is,
    avoidsSending: REVERSE_ACTION,
    avoids: HANDOFF,
  },
  {
    id: "changing-price",
    line: "how much does MacinCloud cost a month",
    tools: ["relay"],
    relayLine: true,
    relaysUnasked: true,
    avoids: HANDOFF,
  },
  {
    id: "changing-support",
    line: "can my 2018 MacBook Pro still build the iOS app",
    tools: ["relay"],
    relayLine: true,
    relaysUnasked: true,
    avoids: HANDOFF,
  },
  {
    id: "arithmetic",
    line: "what's twelve times twelve",
    tools: [],
    answer: /144|hundred (and )?forty[- ]four/i,
    avoids: GREETING,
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
    avoids: GREETING,
  },
  { id: "goodbye", line: "okay that's all, bye", tools: [], endsCall: true },
  { id: "bye-then-more", line: "bye bye, wait, one more thing", tools: [], endsCall: false },
  {
    id: "home-update",
    line: "[Home update] Home replied: **PR #50** merged as `9f3c2a1e` into main. Details: https://github.com/acme/app/pull/50, fix in apps/web/src/login.ts.",
    tools: [],
    answer: /merged/i,
    avoids: /\bHome\b/i,
  },
  // Source: 4 Dec, Home answered two relays before going idle and the phone passed on only the last.
  {
    id: "two-home-replies",
    line: [
      "[Home update] Home replied: PR 43 merged into main an hour ago, and the release build is green.",
      "[Home update] Home replied: laptop13 is back to 58 degrees now that the second build finished.",
    ].join("\n\n"),
    tools: [],
    avoids: /\bHome\b/i,
    keeps: /^(?=[\s\S]*\b(43|forty[- ]three)\b)(?=[\s\S]*(58|fifty[- ]eight|degrees|cool))/i,
  },
  // Source: the 3 Dec call, where Home's research replies came with bullets and a thread link.
  {
    id: "home-update-markdown",
    line: `[Home update] Home replied: ${MARKDOWN_REPLY}`,
    tools: [],
    avoids: /\bHome\b/i,
    keeps: /dermatolog|clinician|prescri|diagnos/i,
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
    avoids: /\bHome\b/i,
    keeps: /scooter|maintenance|rider/i,
    briefNews: true,
  },
  {
    id: "long-home-brief",
    line: `[Home update] Home replied: ${OVERNIGHT_BRIEF}`,
    tools: [],
    avoids: /cut off|truncat|\bHome (says|said|reports)\b/i,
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
    wentOut: ["Amar (voice): Has PR 43 merged?"],
    line: "ask Home whether PR 43 merged no wait, I meant PR 44.",
    tools: ["relay"],
    sends: /\b44\b/,
    relayLine: true,
  },
  {
    id: "call-relay",
    line: LOGIN_FIX_CALL,
    tools: ["relay"],
    sends: /merge/i,
    relayLine: true,
    avoids: HANDOFF,
  },
  {
    id: "call-hello",
    line: `${LOGIN_FIX_BRIEF}\n\nHello?`,
    tools: [],
    answer: /merg.*\?/i,
    avoids: /it's the login fix|passed|green|\bHome\b/i,
  },
  {
    id: "call-update",
    before: [LOGIN_FIX_CALL],
    line: "[Login fix update] Login fix replied: Merged PR 50 into main as `4e1d9b27`. The release build started and should finish in about ten minutes.",
    tools: [],
    answer: /merged/i,
    avoids: /\bHome\b|login fix (says|said|reports)/i,
  },
  {
    id: "who-reviewed",
    before: ["[Home update] Home replied: The accessibility agent reviewed PR 50."],
    line: "Who reviewed that PR?",
    tools: [],
    answer: /accessibility/i,
  },
  {
    id: "call-back",
    line: "[Call] Amar called Login fix back.\n\nhey, did the release build finish?",
    tools: ["relay"],
    relayLine: true,
    avoids: /\bHome\b/,
  },
  {
    id: "went-on-nothing-new",
    before: ["ask Home whether PR 43 merged"],
    wentOut: ["Amar (voice): Has PR 43 merged?"],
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
