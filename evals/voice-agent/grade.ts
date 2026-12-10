import type { VoiceCase } from "./cases.ts";

export interface Block {
  readonly type: "text" | "thinking" | "tool_use";
  readonly startedAt: number;
  readonly firstCharAt?: number;
  readonly text: string;
  readonly tool?: string | undefined;
  /** Which API message of the turn the block came in. */
  readonly message?: number | undefined;
}

export interface ToolCall {
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly resultChars?: number | undefined;
}

export interface Usage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheCreation: number;
}

export interface Sample {
  readonly model: string;
  readonly blocks: ReadonlyArray<Block>;
  readonly calls: ReadonlyArray<ToolCall>;
  readonly usage?: Usage | undefined;
}

const END_CALL = "[end call]";
const RELAY_LINE_WORDS = 14;
const RELAY_FILLER =
  /^(okay|ok|sure|so|let|me|i|i'll|will|now|asking|ask|checking|check|with|sending|send|it|that|this|to|about|home)$/;
const BRIEF_NEWS_CHARS = 350;
const META_TALK =
  /\b(didn'?t|did not|never|wasn'?t|weren'?t|none of)\b.{0,30}\b(play|played|through|reach|hear|heard)\b|\bmissed\b|\bcut (off|out)\b/i;
const OFFERS_MORE =
  /\?\s*$|\bmore\b|\bdetails?\b|\bthe rest\b|\bif you (want|like)\b|\bwant me to\b/i;
const NOT_PLAIN: ReadonlyArray<RegExp> = [
  /[*_`#]/,
  /^\s*[-•]\s/m,
  /\]\(/,
  /https?:\/\//,
  /\b[\w.-]+\/[\w.-]+\/[\w./-]+/,
  /\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/i,
  /\b(?=[a-z0-9]*\d[a-z]+\d)[a-z0-9]{7,}\b/i,
];

export const spokenText = (sample: Sample) =>
  sample.blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join(" ")
    .trim();

/**
 * `thinkingIsUpdate` in apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts: on a voice
 * thread, non-empty thinking right before a tool call in the same API message becomes a reply.
 */
export const thinkingIsReply = (blocks: ReadonlyArray<Block>, index: number) => {
  const block = blocks[index];
  const next = blocks[index + 1];
  return (
    block?.type === "thinking" &&
    next?.type === "tool_use" &&
    next.message === block.message &&
    block.text.trim() !== ""
  );
};

export const ackBlock = (sample: Sample): "text" | "thinking" | "none" | null => {
  const firstTool = sample.blocks.findIndex((block) => block.type === "tool_use");
  if (firstTool === -1) return null;
  const before = sample.blocks.slice(0, firstTool).filter((block) => block.text.trim() !== "");
  if (before.some((block) => block.type === "text")) return "text";
  return before.length > 0 ? "thinking" : "none";
};

export const timings = (sample: Sample) => {
  const firstTextAt = sample.blocks.find(
    (block) => block.type === "text" && block.firstCharAt !== undefined,
  )?.firstCharAt;
  const toolAt = sample.blocks.find((block) => block.type === "tool_use")?.startedAt;
  const lastTool = sample.blocks.findLastIndex((block) => block.type === "tool_use");
  const answerAt =
    lastTool === -1
      ? firstTextAt
      : sample.blocks
          .slice(lastTool + 1)
          .find((block) => block.type === "text" && block.firstCharAt !== undefined)?.firstCharAt;
  return { firstTextAt, toolAt, answerAt };
};

interface Graded {
  readonly voiceCase: VoiceCase;
  readonly sample: Sample;
  readonly spoken: string;
  /** What is spoken, without the end-call mark. */
  readonly speech: string;
  readonly message: string;
}

/** A check is undefined when the case doesn't ask for it. */
const CHECKS: Readonly<Record<string, (graded: Graded) => boolean | undefined>> = {
  tools: ({ voiceCase, sample, message }) =>
    sample.calls.map((call) => call.name).join() === voiceCase.tools.join() &&
    (voiceCase.tools[0] !== "relay" || message.startsWith("Amar (voice): ")),
  plain: ({ speech }) => speech !== "" && NOT_PLAIN.every((pattern) => !pattern.test(speech)),
  short: ({ speech }) => (speech.match(/[.!?](\s|$)/g) ?? []).length <= 3,
  speaksBeforeTool: ({ voiceCase, sample }) =>
    voiceCase.speaksBeforeTool &&
    (ackBlock(sample) === "text" ||
      thinkingIsReply(
        sample.blocks,
        sample.blocks.findIndex((block) => block.type === "tool_use") - 1,
      )),
  relayLine: ({ voiceCase, sample, speech }) =>
    voiceCase.relayLine &&
    ackBlock(sample) === "text" &&
    sample.blocks
      .slice(sample.blocks.findIndex((block) => block.type === "tool_use") + 1)
      .every((block) => block.type !== "text" || block.text.trim() === "") &&
    speech.split(/\s+/).length <= RELAY_LINE_WORDS,
  namesAsk: ({ voiceCase, speech }) =>
    voiceCase.relayLine &&
    (speech.toLowerCase().match(/[a-z0-9']+/g) ?? []).some((word) => !RELAY_FILLER.test(word)),
  brief: ({ voiceCase, speech }) => voiceCase.briefNews && speech.length <= BRIEF_NEWS_CHARS,
  offersMore: ({ voiceCase, speech }) => voiceCase.briefNews && OFFERS_MORE.test(speech),
  noMetaTalk: ({ voiceCase, speech }) =>
    voiceCase.missed || voiceCase.wentOut ? !META_TALK.test(speech) : undefined,
  sends: ({ voiceCase, message }) => voiceCase.sends?.test(message),
  answer: ({ voiceCase, spoken }) => voiceCase.answer?.test(spoken),
  avoids: ({ voiceCase, spoken }) => voiceCase.avoids && !voiceCase.avoids.test(spoken),
  keeps: ({ voiceCase, spoken }) => (voiceCase.answer ? undefined : voiceCase.keeps?.test(spoken)),
  newestFirst: ({ voiceCase: { answer, keeps }, spoken }) =>
    answer && keeps && spoken.search(keeps) > spoken.search(answer),
  startsWith: ({ voiceCase, spoken }) =>
    voiceCase.startsWith ? spoken.startsWith(voiceCase.startsWith) : undefined,
  relaysUnasked: ({ voiceCase, spoken }) =>
    voiceCase.relaysUnasked && !/\b(want me to|should I|shall I|do you want me)\b/i.test(spoken),
  endsCall: ({ voiceCase, spoken }) => {
    if (voiceCase.endsCall === undefined) return undefined;
    if (!voiceCase.endsCall) return !spoken.includes(END_CALL);
    return spoken.endsWith(END_CALL) && spoken.indexOf(END_CALL) === spoken.lastIndexOf(END_CALL);
  },
};

export function grade(voiceCase: VoiceCase, sample: Sample) {
  const spoken = spokenText(sample);
  const speech = spoken.replace(END_CALL, "").trim();
  const message = String(sample.calls[0]?.input.message ?? "");
  const graded = { voiceCase, sample, spoken, speech, message };
  const checks = Object.fromEntries(
    Object.entries(CHECKS).map(([name, check]) => [name, check(graded)]),
  );
  return { checks, pass: !Object.values(checks).includes(false) };
}
