import type { HistoryWorld } from "./world.ts";
import { LARGE_WORLD } from "./world-large.ts";
import { R3_WORLD } from "./world-r3.ts";

const r2UserTextByPosition = new Map(
  LARGE_WORLD.messages.filter((m) => m.from === "user").map((m) => [m.position, m.text]),
);

// Real threads keep tool calls between messages, so a reply sits about 4 to 5 positions after
// the question (measured on the live database). Consecutive positions would let a fixed
// offset from a search hit land on the reply, which production never allows.
function spread<T extends object>(messages: ReadonlyArray<T>) {
  let position = 0;
  return messages.map((message, index) => {
    position += 1 + ((index * 5) % 8);
    return { ...message, position };
  });
}

const WORDED_AS_R2: HistoryWorld = {
  ...R3_WORLD,
  messages: R3_WORLD.messages.map((m) => {
    if (m.from !== "user") return m;
    const text = r2UserTextByPosition.get(m.position);
    if (text === undefined) {
      throw new Error(`Missing r2 user message at position ${m.position}`);
    }
    return { ...m, text };
  }),
  children: R3_WORLD.children.map((child, idx) => {
    const r2Child = LARGE_WORLD.children[idx];
    if (r2Child === undefined) {
      throw new Error(`Missing r2 child at index ${idx}`);
    }
    return { ...child, title: r2Child.title };
  }),
};

export const R4_WORLD: HistoryWorld = {
  ...WORDED_AS_R2,
  messages: spread(WORDED_AS_R2.messages),
  children: WORDED_AS_R2.children.map((child) => ({ ...child, messages: spread(child.messages) })),
};

const transcriptFeedback = (day: string, note: string) => [
  {
    from: "user" as const,
    at: `${day}T08:20:00.000Z`,
    text: `Amar: Feedback on the voice transcript: ${note}`,
  },
  {
    from: "home" as const,
    at: `${day}T08:21:00.000Z`,
    text: "Noted, passing it to the speech-to-text thread.",
  },
];

const transcriptAsk = (day: string) => ({
  from: "user" as const,
  at: `${day}T18:05:00.000Z`,
  text: "Amar: Send me the voice transcript of today's call.",
});

export const FIRST_FEEDBACK_WORLD: HistoryWorld = {
  ...R4_WORLD,
  messages: spread(
    [
      ...WORDED_AS_R2.messages,
      {
        from: "user" as const,
        at: "2026-11-12T08:20:00.000Z",
        text: "Amar: The voice transcription in the call app is okay but not great; it keeps mishearing product names.",
      },
      {
        from: "home" as const,
        at: "2026-11-12T08:22:00.000Z",
        text: "Noted. I'll compare speech-to-text options for the call app and report back.",
      },
      ...transcriptFeedback("2026-11-20", "it dropped the last word of most sentences."),
      ...transcriptFeedback("2026-11-30", "it wrote Kestrel as Castrol twice."),
      ...transcriptFeedback("2026-12-07", "it still mishears product names."),
      ...["11-17", "11-21", "11-23", "11-26", "11-28", "12-01", "12-02", "12-04", "12-06"].map(
        (day) => transcriptAsk(`2026-${day}`),
      ),
    ].toSorted((left, right) => left.at.localeCompare(right.at)),
  ),
};
