// oxlint-disable effecttsgo/global-date -- Message times are formatted from wall-clock "now" in the viewer's zone via Intl.
// Formatters pin the default zone when built, and Hermes keeps Date's local offset until a cold
// start (react/react-native#59131), so formatting and day checks follow the zone Intl reports.
function buildFormatters(timeZone: string, locale?: string, is24Hour?: boolean) {
  return {
    timeZone,
    time: new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone,
      ...(is24Hour === undefined ? {} : { hourCycle: is24Hour ? "h23" : "h12" }),
    }),
    date: new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric", timeZone }),
    dateWithYear: new Intl.DateTimeFormat(locale, {
      month: "numeric",
      day: "numeric",
      year: "numeric",
      timeZone,
    }),
    year: new Intl.DateTimeFormat(locale, { year: "numeric", timeZone }),
  };
}

// Reading the zone builds a formatter (tens of µs), so feed rows share one read per second.
const ZONE_RECHECK_MS = 1_000;
let formatters: ReturnType<typeof buildFormatters> | null = null;
let zoneCheckedAt = 0;
function currentFormatters() {
  const now = Date.now();
  if (formatters && Math.abs(now - zoneCheckedAt) < ZONE_RECHECK_MS) return formatters;
  zoneCheckedAt = now;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!formatters || formatters.timeZone !== timeZone) formatters = buildFormatters(timeZone);
  return formatters;
}

const clockOptions = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
const longDateOptions = {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
} as const;

function buildHomeFormatters(timeZone: string, locale: string | undefined) {
  const shortDate = { weekday: "short", day: "numeric", month: "short", timeZone } as const;
  return {
    timeZone,
    locale,
    clock: new Intl.DateTimeFormat(locale, { ...clockOptions, timeZone }),
    label: new Intl.DateTimeFormat(locale, { ...longDateOptions, ...clockOptions, timeZone }),
    date: new Intl.DateTimeFormat(locale, shortDate),
    dateWithYear: new Intl.DateTimeFormat(locale, { ...shortDate, year: "numeric" }),
    fullDate: new Intl.DateTimeFormat(locale, { ...longDateOptions, timeZone }),
    day: new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "numeric",
      day: "numeric",
      timeZone,
    }),
  };
}

// Keyed by locale, so the locale-free day key read on every render doesn't evict the marks' set.
const homeFormatters = new Map<string | undefined, ReturnType<typeof buildHomeFormatters>>();

/** Home's always-24-hour clock and its day labels, in the viewer's zone. */
export function homeTimeFormat(locale?: string) {
  const { timeZone } = currentFormatters();
  const cached = homeFormatters.get(locale);
  const f = cached?.timeZone === timeZone ? cached : buildHomeFormatters(timeZone, locale);
  homeFormatters.set(locale, f);
  const dayParts = (timestamp: number) => {
    const parts = f.day.formatToParts(timestamp);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((candidate) => candidate.type === type)?.value);
    return { year: part("year"), month: part("month"), day: part("day") };
  };
  return {
    /** Always `HH:mm`; some locales, such as id-ID, would print `21.42`. */
    clock: (timestamp: number) => {
      const parts = f.clock.formatToParts(timestamp);
      const part = (type: Intl.DateTimeFormatPartTypes) =>
        parts.find((candidate) => candidate.type === type)?.value;
      return `${part("hour")}:${part("minute")}`;
    },
    label: (timestamp: number) => f.label.format(timestamp),
    fullDate: (timestamp: number) => f.fullDate.format(timestamp),
    date: (timestamp: number, withYear: boolean) =>
      (withYear ? f.dateWithYear : f.date).format(timestamp),
    /** `YYYY-MM-DD` of the local day. */
    dayKey: (timestamp: number) => {
      const { year, month, day } = dayParts(timestamp);
      return isoDay(Date.UTC(year, month - 1, day));
    },
  };
}

export function previousDayKey(dayKey: string): string {
  const [year = 0, month = 1, day = 1] = dayKey.split("-").map(Number);
  return isoDay(Date.UTC(year, month - 1, day - 1));
}

const isoDay = (utcMs: number) => new Date(utcMs).toISOString().slice(0, 10);

/** Time only for today's messages; older ones lead with the day and month. */
export function formatMessageTimestamp(
  input: string,
  nowMs: number = Date.now(),
  f: ReturnType<typeof buildFormatters> = currentFormatters(),
): string {
  const timestamp = Date.parse(input);
  if (Number.isNaN(timestamp)) return "";
  const time = f.time.format(timestamp);
  const dateWithYear = f.dateWithYear.format(timestamp);
  if (dateWithYear === f.dateWithYear.format(nowMs)) return time;
  const sameYear = f.year.format(timestamp) === f.year.format(nowMs);
  return `${sameYear ? f.date.format(timestamp) : dateWithYear} ${time}`;
}

/** `is24Hour` overrides the locale's hour cycle with the system clock preference when known. */
export function createMessageTimeFormatter(is24Hour: boolean | undefined, locale?: string) {
  let cached: ReturnType<typeof buildFormatters> | null = null;
  return (input: string, nowMs?: number): string => {
    const { timeZone } = currentFormatters();
    if (cached?.timeZone !== timeZone) cached = buildFormatters(timeZone, locale, is24Hour);
    return formatMessageTimestamp(input, nowMs, cached);
  };
}
