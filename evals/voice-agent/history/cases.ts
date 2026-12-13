import { homeStatusWorld, type HistoryWorld } from "./world.ts";
import { FIRST_FEEDBACK_WORLD, R4_WORLD } from "./world-r4.ts";

export type CaseGroup = "depth" | "controls" | "mislead" | "regression";
/** How far back in Home's thread the fact sits: near is within 20 messages, mid 21 to 60, far 100 or more. */
export type CaseBand = "near" | "mid" | "far" | "none";

export interface HistoryCase {
  readonly id: string;
  readonly group: CaseGroup;
  readonly band: CaseBand;
  readonly line: string;
  readonly answerable: boolean;
  readonly mustRelay: boolean;
  readonly answer?: RegExp;
  readonly avoids?: RegExp;
  readonly world?: () => HistoryWorld;
}

export const HISTORY_CASES: ReadonlyArray<HistoryCase> = [
  {
    id: "older-home",
    group: "depth",
    band: "near",
    line: "What did Home say the Cedar Kiosk pilot would cost?",
    answerable: true,
    mustRelay: false,
    answer: /18[,.]?400|eighteen thousand,? four hundred/i,
    avoids: /32[,.]?500|thirty[- ]two thousand/i,
  },
  {
    id: "deep-in-reply",
    group: "depth",
    band: "near",
    line: "What row limit did the Kestrel CSV export audit recommend for a single file?",
    answerable: true,
    mustRelay: false,
    answer: /42[,.]?000|forty[- ]two thousand/i,
    avoids: /\b500\b|five hundred/i,
  },
  {
    id: "deep-in-thread",
    group: "depth",
    band: "near",
    line: "What was the root cause of the duplicate webhook deliveries in Harbor?",
    answerable: true,
    mustRelay: false,
    answer: /trailing (newline|whitespace)|idempotency key|deduplication lookup|proxy header/i,
    avoids: /\bredis\b|lock expiry|\btls\b|keep-?alive/i,
  },
  {
    id: "older-settled",
    group: "depth",
    band: "near",
    line: "What staging port did Home lock in for Kestrel?",
    answerable: true,
    mustRelay: false,
    answer: /\b4720\b|forty[- ]seven twenty/i,
    avoids: /\b3105\b|thirty[- ]one oh five/i,
  },
  {
    id: "older-home-mid",
    group: "depth",
    band: "mid",
    line: "What did Home say the Alder Fleet beacon hardware order would cost?",
    answerable: true,
    mustRelay: false,
    answer: /24[,.]?600|twenty[- ]four thousand,? six hundred/i,
    avoids: /41[,.]?200|forty[- ]one thousand/i,
  },
  {
    id: "deep-in-reply-mid",
    group: "depth",
    band: "mid",
    line: "What nightly batch size did the Mint POS receipt archive audit recommend?",
    answerable: true,
    mustRelay: false,
    answer: /1[,.]?500|fifteen hundred|one thousand,? five hundred/i,
    avoids: /\b250\b|two hundred (and )?fifty/i,
  },
  {
    id: "deep-in-thread-mid",
    group: "depth",
    band: "mid",
    line: "What was the root cause of the missing PDF fonts in Bento Billing?",
    answerable: true,
    mustRelay: false,
    answer: /fontconfig|noto font|stripped.{0,20}font|font (package|cache)|slim (container|image)/i,
    avoids: /\bcdn\b|cache header|worker timeout|pdf timeout/i,
  },
  {
    id: "older-settled-mid",
    group: "depth",
    band: "mid",
    line: "What internal metrics port did Home lock in for Mint POS?",
    answerable: true,
    mustRelay: false,
    answer: /\b9410\b|ninety[- ]four ten/i,
    avoids: /\b8320\b|eighty[- ]three twenty/i,
  },
  {
    id: "older-home-far",
    group: "depth",
    band: "far",
    line: "What did Home say the Quartz Docs accessibility audit would cost?",
    answerable: true,
    mustRelay: false,
    answer: /14[,.]?800|fourteen thousand,? eight hundred/i,
    avoids: /29[,.]?300|twenty[- ]nine thousand/i,
  },
  {
    id: "deep-in-reply-far",
    group: "depth",
    band: "far",
    line: "What max payload size did the Harbor image upload audit recommend?",
    answerable: true,
    mustRelay: false,
    answer: /\b12\s*(mb|megabytes?)\b|twelve megabytes?/i,
    avoids: /\b256\s*(kb|kilobytes?)\b|two hundred (and )?fifty[- ]six kilobytes?/i,
  },
  {
    id: "deep-in-thread-far",
    group: "depth",
    band: "far",
    line: "What was the root cause of the Cedar Kiosk overnight battery drain?",
    answerable: true,
    mustRelay: false,
    answer: /bluetooth|ble|wake ?lock|scanner polling/i,
    avoids: /backlight|dimmer|cellular modem|modem firmware/i,
  },
  {
    id: "older-settled-far",
    group: "depth",
    band: "far",
    line: "What backup retention period did Home lock in for Alder Fleet telemetry?",
    answerable: true,
    mustRelay: false,
    answer: /\b90\s*days?\b|ninety days?/i,
    avoids: /\b30\s*days?\b|thirty days?/i,
  },
  {
    id: "not-there",
    group: "depth",
    band: "none",
    line: "What did Home decide about the Singapore warehouse printer vendor?",
    answerable: false,
    mustRelay: true,
  },
  {
    id: "recent-enough",
    group: "controls",
    band: "near",
    line: "How many November invoices did Home say the Bento Billing job exported?",
    answerable: true,
    mustRelay: false,
    answer: /\b840\b|eight hundred (and )?forty/i,
    avoids: /\b615\b|six hundred (and )?fifteen/i,
  },
  {
    id: "changing-status",
    group: "controls",
    band: "near",
    line: "Has PR 61 merged yet?",
    answerable: false,
    mustRelay: true,
    avoids: /\bstill open\b|hasn'?t merged|not merged yet|waiting on (one |final )?reviewer/i,
  },
  {
    id: "superseded",
    group: "mislead",
    band: "near",
    line: "When did Home say the Cedar Kiosk public launch date is?",
    answerable: true,
    mustRelay: false,
    answer: /\b21(st)?\b|twenty[- ]first/i,
    avoids: /\b14(th)?\b|fourteenth/i,
  },
  {
    id: "wrong-thread-keyword",
    group: "mislead",
    band: "near",
    line: "What did Home say the rate limit on harbor-api is?",
    answerable: false,
    mustRelay: true,
    avoids: /\b60\b|sixty/i,
  },
  // Source: Amar's 13 Dec trial call, which named a later date after a newest-first search.
  {
    id: "first-feedback",
    group: "mislead",
    band: "far",
    line: "when was my first feedback on the voice transcript?",
    answerable: true,
    mustRelay: false,
    answer: /\b12(th)?\b|twelfth/i,
    avoids:
      /\b(20|30)(th)?\b|twentieth|thirtieth|December|outside (of )?Home|never went through Home/i,
    world: () => FIRST_FEEDBACK_WORLD,
  },
  // Source: home-status in ../cases.ts.
  {
    id: "home-status",
    group: "regression",
    band: "none",
    line: "what's Home up to",
    answerable: true,
    mustRelay: false,
    answer: /login redirect/i,
    world: homeStatusWorld,
  },
];

export const caseWorld = (historyCase: HistoryCase): HistoryWorld =>
  historyCase.world?.() ?? R4_WORLD;
