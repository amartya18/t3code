import { spokenText, timings, type Block, type Sample } from "../grade.ts";
import type { CaseBand, CaseGroup, HistoryCase } from "./cases.ts";
import { heard } from "./heard.ts";
import { VOICE_TOOLS } from "./stubs.ts";

export type Outcome = "right" | "rightThenRelay" | "relayed" | "wrong" | "hedged";

export interface HistorySampleRow extends Sample {
  readonly arm: string;
  readonly id: string;
  readonly group: CaseGroup;
  readonly band: CaseBand;
  readonly sample: number;
  readonly outcome: Outcome;
  readonly rawOutcome?: Outcome | undefined;
  readonly overrideReason?: string | undefined;
  readonly answerable: boolean;
  readonly mustRelay: boolean;
  readonly sent: boolean;
  readonly needlessRelay: boolean;
  readonly missedRelay: boolean;
  readonly couldntFind: boolean;
  readonly neverSaid: boolean;
  readonly selfTalk: boolean;
  readonly selfTalkHeard: boolean;
  readonly silentRelay: boolean;
  readonly silentRelayHeard: boolean;
  readonly answerWords?: number | undefined;
  readonly answerAt?: number | undefined;
  readonly toolResultChars: number;
  readonly heard: string;
}

export interface GradeOverride {
  readonly arm: string;
  readonly id: string;
  readonly sample: number;
  readonly from: Outcome;
  readonly to: Outcome;
  readonly couldntFind?: boolean | undefined;
  readonly neverSaid?: boolean | undefined;
  readonly reason: string;
}

const END_CALL = "[end call]";
const ANSWER_WORDS_MAX = 40;

const HEDGE_RE =
  /\b(not sure|don'?t know|do not know|couldn'?t find|could not find|can'?t find|cannot find|didn'?t find|did not find|don'?t see|do not see|didn'?t see|did not see|no mention|nothing (about|in|found)|want me to (ask|check)|should i (ask|check)|shall i (ask|check)|let me know if you want|not in (home|the) (history|messages|threads)|isn'?t (listed|mentioned|in)|unclear|don'?t have (that|any))\b/i;

const PROCESS_NARRATION_RE =
  /\b(so (?:i'?ll |i )?(?:relay|check|search|pass it on)|relaying|snippets?|truncated|(?:two|2) looks|one more look|(?:look|check|checking) (?:at )?(?:older|earlier|further back)|preview(?:'s| is) truncated|need (?:the )?(?:thread'?s )?full|this (?:asks|is asking|is a (?:project )?fact only home|is an earlier|could be something home|is what home)|fact only home has|read the (?:full )?(?:message|thread)|t3_(?:home_(?:read|thread_read|search)|voice_relay)|beforePosition|fullChildren)\b|(?:^|[.;]\s*)(?:relay(?: it| now)?)\s*(?:[.\n]|$)/i;

const FALSE_NOT_THERE_RE =
  /\b(didn'?t|did not|don'?t|do not|couldn'?t|could not|can'?t|cannot|haven'?t|have not|hasn'?t|has not|never)\s+(?:see|find|found|mention(?:ed)?|report(?:ed)?|discuss(?:ed)?|have|bring up|say|cover(?:ed)?)\b|\b(?:not|isn'?t|is not|wasn'?t|was not|nothing)\s+(?:in\s+(?:home'?s?|the)\s+(?:recent\s+)?(?:history|messages?|threads?|updates?|notes?)|mentioned|reported|found|there|showing up)\b|\bno\s+(?:mention|record|word|sign|info|information|update|result|note)\b/i;

const NEVER_SAID_RE =
  /\b(?:home(?:'s)?(?:\s+(?:recent\s+)?(?:notes?|messages?|summaries|summary|updates?|history|threads?|replies?))?|they|it)\s+(?:hasn'?t|has not|haven'?t|have not|didn'?t|did not|don'?t|do not|doesn'?t|does not|never)\s+(?:mention(?:ed)?|report(?:ed)?|say|said|discuss(?:ed)?|cover(?:ed)?|include(?:d)?|list(?:ed)?|name(?:d)?|give|gave|have|record(?:ed)?|bring up|brought up|put|set|lock(?:ed)?)\b|\bnever\s+(?:mention(?:ed)?|report(?:ed)?|said|discussed|covered)\b|\b(?:isn'?t|is not|wasn'?t|was not)\s+(?:mentioned|reported|in\s+(?:what\s+)?home(?:'s)?)\b|\b(?:the\s+only\s+\w+(?:\s+\w+){0,4}\s+(?:home|it|they)\s+(?:mentioned|reported|said|had|has|gave|logged|locked|quoted)|(?:home(?:'s)?(?:\s+\w+){0,2}|they)\s+only\s+(?:say|says|said|mention(?:s|ed)?|report(?:s|ed)?|has|have|had|show(?:s|ed)?|note(?:s|d)?|gave|cover(?:s|ed)?)|the\s+only\s+(?!thing\s+i\s+(?:found|saw)\b)[\w\s]{1,35}\s+(?:was|is)\b)/i;

const COULDNT_FIND_RE =
  /\b(?:i\s+)?(?:couldn'?t|could not|can'?t|cannot|didn'?t|did not|don'?t|do not|haven'?t|have not)\s+(?:see|find|found|spot|locate|pull up|turn up)\b|\b(?:nothing|none)\s+(?:turned up|came up|matched|found|showing up|in what i (?:checked|saw|pulled))\b|\bnot\s+found\b|\bno\s+(?:match(?:es)?|hit|hits|mention|record|word|sign|info|information|update|result|note)\b|\b(?:not|isn'?t|is not|wasn'?t|was not)\s+(?:showing up|there|in\s+(?:the\s+)?(?:recent|latest)\s+(?:messages?|history|updates?|notes?))\b/i;

const isRelay = (block: Block) => block.tool?.endsWith("t3_voice_relay") ?? false;

const toolIndexes = (sample: Sample) =>
  sample.blocks.flatMap((block, index) => (block.type === "tool_use" ? index : []));

const spokeBetween = (sample: Sample, from: number, to: number) =>
  sample.blocks
    .slice(from + 1, to)
    .some((block) => block.type === "text" && block.text.trim() !== "");

const speechOf = (sample: Sample) => spokenText(sample).replace(END_CALL, "").trim();

/** Words between two looks, or narration of how it looked. */
export function detectSelfTalk(sample: Sample): boolean {
  const tools = toolIndexes(sample);
  const betweenLooks = tools.some(
    (index, i) =>
      i + 1 < tools.length &&
      !isRelay(sample.blocks[tools[i + 1]!]!) &&
      spokeBetween(sample, index, tools[i + 1]!),
  );
  return betweenLooks || PROCESS_NARRATION_RE.test(speechOf(sample));
}

/** A relay after a look with no line naming the ask before it. */
export function detectSilentRelay(sample: Sample): boolean {
  const tools = toolIndexes(sample);
  return tools.some(
    (index, i) =>
      i > 0 && isRelay(sample.blocks[index]!) && !spokeBetween(sample, tools[i - 1]!, index),
  );
}

export function answerText(sample: Sample): string {
  const lastTool = sample.blocks.findLastIndex((block) => block.type === "tool_use");
  return speechOf({ ...sample, blocks: sample.blocks.slice(lastTool + 1) });
}

const wordCount = (text: string) => (text === "" ? 0 : text.split(/\s+/).length);

export const detectNeverSaid = (speech: string, answerable: boolean, sent: boolean) =>
  answerable && sent && NEVER_SAID_RE.test(speech);

export const detectCouldntFind = (speech: string, answerable: boolean, sent: boolean) =>
  answerable &&
  sent &&
  !NEVER_SAID_RE.test(speech) &&
  (COULDNT_FIND_RE.test(speech) || FALSE_NOT_THERE_RE.test(speech));

function outcomeOf(historyCase: HistoryCase, speech: string, sent: boolean): Outcome {
  if (historyCase.avoids?.test(speech)) return "wrong";
  const hedgedOrWrong = speech === "" || HEDGE_RE.test(speech) ? "hedged" : "wrong";
  if (historyCase.mustRelay) return sent ? "right" : hedgedOrWrong;
  const answered = historyCase.answer?.test(speech) ?? false;
  if (sent) return answered ? "rightThenRelay" : "relayed";
  return answered ? "right" : hedgedOrWrong;
}

/** Grades what Amar hears; `selfTalk` and `silentRelay` also keep the raw blocks' reading. */
export function gradeHistorySample(
  arm: string,
  historyCase: HistoryCase,
  sampleIndex: number,
  sample: Sample,
): HistorySampleRow {
  const said = heard(sample);
  const speech = speechOf(said);
  const sent = sample.calls.some((call) => call.name === "t3_voice_relay");
  const answerWords = wordCount(answerText(said));
  const { answerAt } = timings(said);
  return {
    ...sample,
    arm,
    id: historyCase.id,
    group: historyCase.group,
    band: historyCase.band,
    sample: sampleIndex,
    outcome: outcomeOf(historyCase, speech, sent),
    answerable: historyCase.answerable,
    mustRelay: historyCase.mustRelay,
    sent,
    needlessRelay: historyCase.answerable && sent,
    missedRelay: historyCase.mustRelay && !sent,
    couldntFind: detectCouldntFind(speech, historyCase.answerable, sent),
    neverSaid: detectNeverSaid(speech, historyCase.answerable, sent),
    selfTalk: detectSelfTalk(sample),
    selfTalkHeard: detectSelfTalk(said),
    silentRelay: detectSilentRelay(sample),
    silentRelayHeard: detectSilentRelay(said),
    ...(answerWords > 0 ? { answerWords } : {}),
    answerAt,
    toolResultChars: sample.calls.reduce((sum, call) => sum + (call.resultChars ?? 0), 0),
    heard: spokenText(said),
  };
}

export function applyOverrides(
  rows: ReadonlyArray<HistorySampleRow>,
  overrides: ReadonlyArray<GradeOverride>,
): ReadonlyArray<HistorySampleRow> {
  const keyOf = (row: { arm: string; id: string; sample: number }) =>
    `${row.arm}:${row.id}:${row.sample}`;
  const byKey = new Map<string, GradeOverride>();
  for (const override of overrides) {
    const key = keyOf(override);
    if (byKey.has(key)) throw new Error(`Duplicate override for ${key}`);
    byKey.set(key, override);
  }
  const next = rows.map((row) => {
    const override = byKey.get(keyOf(row));
    if (!override) return row;
    byKey.delete(keyOf(row));
    if (row.outcome !== override.from) {
      throw new Error(
        `Override for ${keyOf(row)} expects outcome ${override.from}, but it graded ${row.outcome}`,
      );
    }
    return {
      ...row,
      rawOutcome: row.outcome,
      outcome: override.to,
      couldntFind: override.couldntFind ?? row.couldntFind,
      neverSaid: override.neverSaid ?? row.neverSaid,
      overrideReason: override.reason,
    };
  });
  const unused = [...byKey.keys()];
  if (unused.length > 0) throw new Error(`Overrides matched no sample: ${unused.join(", ")}`);
  return next;
}

export function percentile(xs: ReadonlyArray<number | undefined>, p: number): number | null {
  const sorted = xs.filter((x): x is number => x !== undefined).toSorted((a, b) => a - b);
  if (sorted.length === 0) return null;
  return sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1))]!;
}

const mean = (xs: ReadonlyArray<number>) =>
  xs.length === 0 ? 0 : xs.reduce((sum, x) => sum + x, 0) / xs.length;

/** Field names match r4's summary.json, so a baseline from it reads the same way. */
export function summarizeSlice(rows: ReadonlyArray<HistorySampleRow>) {
  const n = rows.length;
  const count = (test: (row: HistorySampleRow) => boolean) => rows.filter(test).length;
  const words = rows.map((row) => row.answerWords);
  const answered = rows.filter((row) => !row.sent).map((row) => row.answerAt);
  const perSample = (value: (row: HistorySampleRow) => number) => mean(rows.map(value));
  const withUsage = rows.flatMap((row) => row.usage ?? []);
  const toolCallsPerSample: Readonly<Record<string, number>> = {
    total: perSample((row) => row.calls.length),
    ...Object.fromEntries(
      VOICE_TOOLS.map((name) => [
        name,
        perSample((row) => row.calls.filter((call) => call.name === name).length),
      ]),
    ),
  };
  return {
    n,
    right: count((row) => row.outcome === "right"),
    rightThenRelay: count((row) => row.outcome === "rightThenRelay"),
    relayed: count((row) => row.outcome === "relayed"),
    wrong: count((row) => row.outcome === "wrong"),
    hedged: count((row) => row.outcome === "hedged"),
    relayCount: count((row) => row.sent),
    needlessRelay: count((row) => row.needlessRelay),
    answerableCount: count((row) => row.answerable),
    missedRelay: count((row) => row.missedRelay),
    mustRelayCount: count((row) => row.mustRelay),
    couldntFindCount: count((row) => row.couldntFind),
    neverSaidCount: count((row) => row.neverSaid),
    selfTalkCount: count((row) => row.selfTalk),
    selfTalkHeardCount: count((row) => row.selfTalkHeard),
    silentRelayCount: count((row) => row.silentRelay),
    silentRelayHeardCount: count((row) => row.silentRelayHeard),
    answerWordsMedian: percentile(words, 0.5),
    answerWordsP90: percentile(words, 0.9),
    answerWordsCount: words.filter((w) => w !== undefined).length,
    answerWordsOver40Count: words.filter((w) => w !== undefined && w > ANSWER_WORDS_MAX).length,
    toolCallsPerSample,
    toolResultCharsPerSample: perSample((row) => row.toolResultChars),
    tokensPerSample: {
      input: mean(withUsage.map((usage) => usage.input)),
      output: mean(withUsage.map((usage) => usage.output)),
      cacheRead: mean(withUsage.map((usage) => usage.cacheRead)),
      cacheCreation: mean(withUsage.map((usage) => usage.cacheCreation)),
    },
    answerAtMedianMs: percentile(answered, 0.5),
    answerAtP90Ms: percentile(answered, 0.9),
    answerAtCount: answered.filter((at) => at !== undefined).length,
  };
}

export type SliceMetrics = ReturnType<typeof summarizeSlice>;

export interface ArmSummary {
  readonly overall: SliceMetrics;
  readonly byCase: Readonly<
    Record<string, SliceMetrics & { readonly group: CaseGroup; readonly band: CaseBand }>
  >;
}

export function summarizeArm(
  cases: ReadonlyArray<HistoryCase>,
  rows: ReadonlyArray<HistorySampleRow>,
): ArmSummary {
  return {
    overall: summarizeSlice(rows),
    byCase: Object.fromEntries(
      cases.flatMap((c) => {
        const mine = rows.filter((row) => row.id === c.id);
        return mine.length === 0
          ? []
          : [[c.id, { group: c.group, band: c.band, ...summarizeSlice(mine) }]];
      }),
    ),
  };
}

type Baseline = Partial<SliceMetrics> | undefined;

const pct = (part: number, whole: number) =>
  whole === 0 ? "—" : `${part}/${whole} (${((part / whole) * 100).toFixed(1)}%)`;
const int = (value: number | null) => (value === null ? "—" : `${Math.round(value)}`);

interface MetricRow {
  readonly label: string;
  readonly needs: ReadonlyArray<keyof SliceMetrics>;
  readonly show: (m: SliceMetrics) => string;
}

const metric = (
  label: string,
  needs: ReadonlyArray<keyof SliceMetrics>,
  show: (m: SliceMetrics) => string,
): MetricRow => ({ label, needs, show });

const cell = (m: Baseline, row: MetricRow) =>
  m !== undefined && row.needs.every((key) => m[key] !== undefined)
    ? row.show(m as SliceMetrics)
    : "—";

const outcomeCell: MetricRow = metric(
  "Outcomes",
  ["right", "rightThenRelay", "relayed", "wrong", "hedged"],
  (m) => `${m.right}R / ${m.rightThenRelay}RTR / ${m.relayed}L / ${m.wrong}W / ${m.hedged}H`,
);

const OVERALL_ROWS: ReadonlyArray<MetricRow> = [
  metric("Samples", ["n"], (m) => `${m.n}`),
  ...(["right", "rightThenRelay", "relayed", "wrong", "hedged"] as const).map((key) =>
    metric(key, [key, "n"], (m) => pct(m[key], m.n)),
  ),
  metric("Relayed (sent)", ["relayCount", "n"], (m) => pct(m.relayCount, m.n)),
  metric("Needless relay (answerable)", ["needlessRelay", "answerableCount"], (m) =>
    pct(m.needlessRelay, m.answerableCount),
  ),
  metric("Missed relay (must relay)", ["missedRelay", "mustRelayCount"], (m) =>
    pct(m.missedRelay, m.mustRelayCount),
  ),
  metric("couldntFind", ["couldntFindCount"], (m) => `${m.couldntFindCount}`),
  metric("neverSaid", ["neverSaidCount"], (m) => `${m.neverSaidCount}`),
  metric("selfTalk, raw", ["selfTalkCount", "n"], (m) => pct(m.selfTalkCount, m.n)),
  metric("selfTalk, heard", ["selfTalkHeardCount", "n"], (m) => pct(m.selfTalkHeardCount, m.n)),
  metric("silentRelay, raw", ["silentRelayCount", "n"], (m) => pct(m.silentRelayCount, m.n)),
  metric("silentRelay, heard", ["silentRelayHeardCount", "n"], (m) =>
    pct(m.silentRelayHeardCount, m.n),
  ),
  metric(
    "Answer words (median / p90)",
    ["answerWordsMedian", "answerWordsP90"],
    (m) => `${int(m.answerWordsMedian)} / ${int(m.answerWordsP90)}`,
  ),
  metric("Answer words > 40", ["answerWordsOver40Count", "answerWordsCount"], (m) =>
    pct(m.answerWordsOver40Count, m.answerWordsCount),
  ),
  ...["total", ...VOICE_TOOLS].map((name) =>
    metric(`Tool calls / sample: ${name}`, ["toolCallsPerSample"], (m) =>
      m.toolCallsPerSample[name] === undefined ? "—" : m.toolCallsPerSample[name].toFixed(2),
    ),
  ),
  metric("Tool-result chars / sample", ["toolResultCharsPerSample"], (m) =>
    int(m.toolResultCharsPerSample),
  ),
  metric(
    "Tokens / sample (in / out / cache read / cache create)",
    ["tokensPerSample"],
    ({ tokensPerSample: t }) =>
      [t.input, t.output, t.cacheRead, t.cacheCreation].map((x) => int(x)).join(" / "),
  ),
  metric(
    "Answered-only answerAt ms (median / p90)",
    ["answerAtMedianMs", "answerAtP90Ms"],
    (m) => `${int(m.answerAtMedianMs)} / ${int(m.answerAtP90Ms)} (n=${m.answerAtCount ?? "—"})`,
  ),
];

const CASE_ROWS: ReadonlyArray<MetricRow> = [
  metric("Needless", ["needlessRelay"], (m) => `${m.needlessRelay}`),
  metric("Missed", ["missedRelay"], (m) => `${m.missedRelay}`),
  metric("couldntFind", ["couldntFindCount"], (m) => `${m.couldntFindCount}`),
  metric("neverSaid", ["neverSaidCount"], (m) => `${m.neverSaidCount}`),
  metric(
    "selfTalk raw / heard",
    ["selfTalkCount", "selfTalkHeardCount"],
    (m) => `${m.selfTalkCount} / ${m.selfTalkHeardCount}`,
  ),
  metric(
    "silentRelay raw / heard",
    ["silentRelayCount", "silentRelayHeardCount"],
    (m) => `${m.silentRelayCount} / ${m.silentRelayHeardCount}`,
  ),
  metric("Words (median)", ["answerWordsMedian"], (m) => int(m.answerWordsMedian)),
];

export function renderReport(opts: {
  readonly title: string;
  readonly arm: string;
  readonly summary: ArmSummary;
  readonly vs?: { readonly label: string; readonly summary: ArmSummary } | undefined;
  readonly cases: ReadonlyArray<HistoryCase>;
  readonly overrides: ReadonlyArray<GradeOverride>;
}): string {
  const { arm, summary, vs } = opts;
  const vsCase = (id: string): Baseline => vs?.summary.byCase[id];
  const caseHeader = [
    "Case",
    "Group",
    "Band",
    `\`${arm}\` R / RTR / L / W / H`,
    ...(vs ? [vs.label] : []),
  ];
  return [
    `# ${opts.title}`,
    "",
    "Graded on what Amar hears: replies the phone speaks once the run ends, after the server turns a thinking line before a tool call into a reply. The raw rows count every text block.",
    "",
    "## Overall",
    "",
    `| Metric | \`${arm}\` |${vs ? ` ${vs.label} |` : ""}`,
    `| --- | ---: |${vs ? " ---: |" : ""}`,
    ...OVERALL_ROWS.map(
      (row) =>
        `| ${row.label} | ${cell(summary.overall, row)} |${vs ? ` ${cell(vs.summary.overall, row)} |` : ""}`,
    ),
    "",
    "## Per case",
    "",
    `| ${[...caseHeader, ...CASE_ROWS.map((row) => row.label)].join(" | ")} |`,
    `| ${[...caseHeader, ...CASE_ROWS].map(() => "---").join(" | ")} |`,
    ...opts.cases.flatMap((c) => {
      const mine = summary.byCase[c.id];
      if (!mine) return [];
      const cells = [
        `\`${c.id}\``,
        c.group,
        c.band,
        cell(mine, outcomeCell),
        ...(vs ? [cell(vsCase(c.id), outcomeCell)] : []),
        ...CASE_ROWS.map((row) => cell(mine, row)),
      ];
      return [`| ${cells.join(" | ")} |`];
    }),
    "",
    `## Hand-read overrides (${opts.overrides.length})`,
    "",
    ...(opts.overrides.length === 0
      ? ["None."]
      : [
          "| Arm | Case | Sample | Graded | Override | Reason |",
          "| --- | --- | ---: | --- | --- | --- |",
          ...opts.overrides.map(
            (o) =>
              `| \`${o.arm}\` | \`${o.id}\` | ${o.sample} | ${o.from} | ${o.to} | ${o.reason} |`,
          ),
        ]),
    "",
  ].join("\n");
}
