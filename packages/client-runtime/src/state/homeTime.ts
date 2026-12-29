import { homeTimeFormat, previousDayKey } from "@t3tools/shared/messageTimestamp";

export type HomeSpacing = "turn" | "pause" | "long-pause";

export interface HomeDay {
  readonly key: string;
  readonly relative: "today" | "yesterday" | null;
  readonly date: string;
  readonly fullDate: string;
}

export interface HomeTimeMark {
  readonly clock: string;
  /** Full date and time, for screen readers. */
  readonly label: string;
  /** `turn` for the first item and right after a day divider. */
  readonly spacing: HomeSpacing;
  /** Set where a new local day starts, the first item included. */
  readonly day: HomeDay | null;
}

const PAUSE_MS = 15 * 60_000;
const LONG_PAUSE_MS = 3 * 60 * 60_000;

/** One mark per Home bubble or card, in feed order, from each item's `createdAt`. */
export function homeTimeMarks(
  createdAts: ReadonlyArray<string>,
  nowMs: number,
  locale?: string,
): ReadonlyArray<HomeTimeMark> {
  const format = homeTimeFormat(locale);
  const today = format.dayKey(nowMs);
  const yesterday = previousDayKey(today);
  let previous: { readonly at: number; readonly day: string } | null = null;
  return createdAts.map((createdAt) => {
    const at = Date.parse(createdAt);
    const key = format.dayKey(at);
    const newDay = previous?.day !== key;
    const gap = previous === null ? 0 : at - previous.at;
    previous = { at, day: key };
    return {
      clock: format.clock(at),
      label: format.label(at),
      spacing: newDay || gap <= PAUSE_MS ? "turn" : gap >= LONG_PAUSE_MS ? "long-pause" : "pause",
      day: newDay
        ? {
            key,
            relative: key === today ? "today" : key === yesterday ? "yesterday" : null,
            date: format.date(at, nowMs),
            fullDate: format.fullDate(at),
          }
        : null,
    };
  });
}
