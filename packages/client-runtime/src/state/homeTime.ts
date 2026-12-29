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

export interface HomeTimedItem {
  readonly id: string;
  readonly createdAt: string;
}

const PAUSE_MS = 15 * 60_000;
const LONG_PAUSE_MS = 3 * 60 * 60_000;

/** The viewer's local day as `YYYY-MM-DD`; a `useSyncExternalStore` snapshot over `minuteTick`. */
// oxlint-disable-next-line effecttsgo/global-date -- React reads it as a store snapshot, outside an Effect runtime.
export const homeToday = () => homeTimeFormat().dayKey(Date.now());

/** One mark per Home bubble or card, keyed by item id, from items in feed order. */
export function homeTimeMarks(
  items: ReadonlyArray<HomeTimedItem>,
  today: string,
  locale?: string,
): ReadonlyMap<string, HomeTimeMark> {
  const format = homeTimeFormat(locale);
  const yesterday = previousDayKey(today);
  const marks = new Map<string, HomeTimeMark>();
  let previous: { readonly at: number; readonly day: string } | null = null;
  for (const item of items) {
    const at = Date.parse(item.createdAt);
    if (!Number.isFinite(at)) continue;
    const key = format.dayKey(at);
    const newDay = previous?.day !== key;
    const gap = previous === null ? 0 : at - previous.at;
    previous = { at, day: key };
    marks.set(item.id, {
      clock: format.clock(at),
      label: format.label(at),
      spacing: newDay || gap <= PAUSE_MS ? "turn" : gap >= LONG_PAUSE_MS ? "long-pause" : "pause",
      day: newDay
        ? {
            key,
            relative: key === today ? "today" : key === yesterday ? "yesterday" : null,
            date: format.date(at, key.slice(0, 4) !== today.slice(0, 4)),
            fullDate: format.fullDate(at),
          }
        : null,
    });
  }
  return marks;
}

const sameMark = (a: HomeTimeMark, b: HomeTimeMark) =>
  a.clock === b.clock &&
  a.label === b.label &&
  a.spacing === b.spacing &&
  a.day?.key === b.day?.key &&
  a.day?.relative === b.day?.relative &&
  a.day?.date === b.day?.date;

/**
 * Keeps its map while no item, time or local day changes, so streaming text re-renders no bubble,
 * and keeps each unchanged mark when one does, so a new message re-renders only its neighbours.
 */
export function createHomeTimeMarksCache() {
  let key: string | null = null;
  let marks: ReadonlyMap<string, HomeTimeMark> = new Map();
  return (items: ReadonlyArray<HomeTimedItem>, today: string, locale?: string) => {
    const next = [today, locale, ...items.map((item) => `${item.id}@${item.createdAt}`)].join("\n");
    if (next !== key) {
      key = next;
      const previous = marks;
      marks = new Map(
        Array.from(homeTimeMarks(items, today, locale), ([id, mark]) => {
          const kept = previous.get(id);
          return [id, kept && sameMark(kept, mark) ? kept : mark];
        }),
      );
    }
    return marks;
  };
}
