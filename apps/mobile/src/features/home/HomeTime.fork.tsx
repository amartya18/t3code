import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  createHomeTimeMarksCache,
  homeToday,
  type HomeDay,
  type HomeTimedItem,
  type HomeTimeMark,
} from "@t3tools/client-runtime/state/home-time";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import { useGT } from "gt-react-native";
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { useResolveClassNames } from "uniwind";
import type {
  HighlightLayoutEvent,
  RenderedTextChangeEvent,
  TextHighlight,
} from "react-native-enriched-markdown";

import { AppText as Text } from "../../components/ui/AppText";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import type { SelectableMarkdownTextProps } from "../../native/SelectableMarkdownText.types";
import {
  flattenThemeColor,
  themeColorWithAlpha,
  themeColorWithContrast,
} from "../../lib/mobileTheme";
import type { ThreadFeedRow } from "../threads/pending-thread-feed";
import { isHomeNotice } from "./homeTexting.fork";

export interface HomeBubbleTime {
  readonly mark: HomeTimeMark;
  readonly color: string;
  readonly textStyle: {
    readonly fontFamily: string;
    readonly fontSize: number;
    readonly lineHeight: number;
  };
}

const TRAIL_GAP = 8;
const MEASURE_TIMEOUT_MS = 400;

const homeTimedItems = (rows: ReadonlyArray<ThreadFeedRow>) =>
  rows.flatMap((row): HomeTimedItem[] => {
    if (row.type === "message") {
      const { message } = row;
      const bubble =
        message.role === "assistant" ||
        (message.role === "user" && resolveUserMessagePresentation(message).attribution === null);
      return bubble ? [{ id: message.id, createdAt: message.createdAt }] : [];
    }
    const notice = row.type === "activity-group" ? row.activities[0] : undefined;
    return notice && isHomeNotice(notice.projectedItem.item)
      ? [{ id: notice.projectedItem.item.id, createdAt: notice.createdAt }]
      : [];
  });

export function useHomeTimeMarks(rows: ReadonlyArray<ThreadFeedRow>, homeMain: boolean) {
  const [marks] = useState(createHomeTimeMarksCache);
  const locale = useFormattingLocale();
  const today = useSyncExternalStore(minuteTick.subscribe, homeToday, homeToday);
  return homeMain ? marks(homeTimedItems(rows), today, locale) : null;
}

export function homeTimeColor(foreground: string, surface: string) {
  return themeColorWithContrast(
    flattenThemeColor(themeColorWithAlpha(foreground, 0.68), surface),
    surface,
  );
}

export function homeBubbleTime(
  mark: HomeTimeMark | undefined,
  surface: string | undefined,
  textStyle: HomeBubbleTime["textStyle"] & { readonly color: string },
): HomeBubbleTime | null {
  return mark && surface
    ? { mark, color: homeTimeColor(textStyle.color, surface), textStyle }
    : null;
}

const SURFACES = {
  notice: "bg-subtle-strong",
  ask: "bg-card-alt",
  closedAsk: "bg-subtle",
} as const;

export function useHomeTimeColor(surface: keyof typeof SURFACES) {
  const fill = useResolveClassNames(SURFACES[surface]).backgroundColor;
  const screen = useResolveClassNames("bg-screen text-foreground");
  const flat = flattenThemeColor(String(fill), String(screen.backgroundColor));
  return homeTimeColor(String(screen.color), flat);
}

function HomeDayDivider({ day }: { day: HomeDay }) {
  const gt = useGT();
  const { date, fullDate } = day;
  const [text, label] =
    day.relative === "today"
      ? [gt`Today · ${{ date }}`, gt`Today, ${{ fullDate }}`]
      : day.relative === "yesterday"
        ? [gt`Yesterday · ${{ date }}`, gt`Yesterday, ${{ fullDate }}`]
        : [date, fullDate];
  return (
    <Text
      accessibilityRole="header"
      accessibilityLabel={label}
      className="pt-3.5 pb-2.5 text-center font-t3-medium text-xs text-foreground-muted"
    >
      {text}
    </Text>
  );
}

export function HomeTimeSpacing({ mark, children }: { mark: HomeTimeMark; children: ReactNode }) {
  return (
    <>
      {mark.day ? <HomeDayDivider day={mark.day} /> : null}
      <View
        style={
          mark.spacing === "turn" ? undefined : { paddingTop: mark.spacing === "pause" ? 16 : 28 }
        }
      >
        {children}
      </View>
    </>
  );
}

export function HomeTimeText(props: {
  time: Pick<HomeBubbleTime, "mark" | "color">;
  className?: string;
}) {
  const { time, className } = props;
  return (
    <Text
      accessibilityLabel={time.mark.label}
      className={className}
      style={{
        fontSize: 11,
        lineHeight: 14,
        color: time.color,
        fontVariant: ["tabular-nums"],
      }}
    >
      {time.mark.clock}
    </Text>
  );
}

interface HomeTrail {
  readonly time: HomeBubbleTime;
  readonly maxWidth: number;
  /** `true` trails, `false` takes the row, `null` is still measuring, `undefined` has no text. */
  readonly claim: (inline: boolean | null | undefined) => void;
}

// `undefined` outside a Home bubble; `null` inside one whose last text can't carry the time.
const HomeTrailingTime = createContext<HomeTrail | null | undefined>(undefined);

export function HomeTrailOff({ when, children }: { when: boolean; children: ReactNode }) {
  const trail = use(HomeTrailingTime);
  return (
    <HomeTrailingTime value={when && trail !== undefined ? null : trail}>
      {children}
    </HomeTrailingTime>
  );
}

/**
 * Hosts a bubble's time: the markdown view drawing the last text line trails it when it fits,
 * and otherwise it takes a short row under the content.
 */
export function HomeTimeHost(props: {
  time: HomeBubbleTime | null;
  maxWidth: number;
  /** False when something follows the markdown, so the time takes the short row. */
  trail?: boolean;
  children: ReactNode;
}) {
  const [inline, setInline] = useState<boolean | null | undefined>(undefined);
  const { time, maxWidth, trail = true } = props;
  if (!time) return props.children;
  return (
    <View>
      <HomeTrailingTime value={trail ? { time, maxWidth, claim: setInline } : null}>
        {props.children}
      </HomeTrailingTime>
      {trail && (inline || inline === null) ? null : (
        <HomeTimeText time={time} className="mt-0.5 self-end" />
      )}
    </View>
  );
}

const BLANK = /[\s\u200B-\u200D\u2060\uFEFF]/;
// Native boxes a whole grapheme or nothing, so the highlight must start where the last one does.
const EXTENDS = /^[\p{M}\u200D\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]$/u;
const FLAG = /^[\u{1F1E6}-\u{1F1FF}]$/u;
// Images, display math and fences the native view doesn't draw as text never report a text
// block, so a view ending in one can't say where its last line is.
const ENDS_IN_SLOT = /(?:^|\n)[ \t]*(?:`{3,}|~{3,}|\$\$)[ \t]*$|!\[[^\]]*\]\([^)]*\)$/;

function lastGlyph(shown: RenderedTextChangeEvent | null) {
  const block = shown?.blocks.at(-1);
  if (!shown || block?.kind !== "text" || shown.text.slice(block.end).trim()) return null;
  let end = block.end;
  while (end > block.start && BLANK.test(shown.text.charAt(end - 1))) end -= 1;
  if (end <= block.start) return null;
  const tail = Array.from(shown.text.slice(Math.max(block.start, end - 32), end));
  let first = tail.length - 1;
  while (first > 0) {
    const glyph = tail[first] ?? "";
    const before = tail[first - 1] ?? "";
    const pairedFlag = first === tail.length - 1 && FLAG.test(glyph) && FLAG.test(before);
    if (!EXTENDS.test(glyph) && before !== "\u200D" && !pairedFlag) break;
    first -= 1;
  }
  return { start: end - tail.slice(first).join("").length, end };
}

/**
 * For a markdown view in a Home bubble: a transparent highlight on its last glyph says where the
 * last line ends, and the time trails that line when it fits the bubble's width.
 */
export function useHomeTrail(markdown: string) {
  const hosted = use(HomeTrailingTime);
  const shape = markdown.trimEnd();
  const trail = hosted && (!shape || ENDS_IN_SLOT.test(shape)) ? null : hosted;
  const [shown, setShown] = useState<RenderedTextChangeEvent | null>(null);
  const [line, setLine] = useState<{ readonly right: number; readonly top: number } | null>();
  const [width, setWidth] = useState(0);
  const [silent, setSilent] = useState(false);
  const glyph = trail ? lastGlyph(shown) : null;
  const measured = !trail
    ? undefined
    : shown === null
      ? null
      : !glyph || line === null
        ? false
        : line === undefined || width === 0
          ? null
          : line.right + TRAIL_GAP + width <= trail.maxWidth;
  const fits = measured === null && silent ? false : measured;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native skips events for content it can't box, so a silent view falls back to the short row
  useEffect(() => {
    if (measured !== null) return;
    const timer = setTimeout(() => setSilent(true), MEASURE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [measured]);
  const inline = fits === true ? line : null;
  const claim = trail?.claim;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the host must not draw its short row before this view has measured its last line
  useLayoutEffect(() => {
    claim?.(fits);
    return () => claim?.(undefined);
  }, [claim, fits]);
  const highlight: TextHighlight | null = glyph ? { ...glyph, color: "transparent" } : null;
  const style: StyleProp<ViewStyle> = inline
    ? { minWidth: inline.right + TRAIL_GAP + width }
    : undefined;
  return {
    hosted: hosted !== undefined,
    highlight,
    style,
    onRenderedTextChange: (event: RenderedTextChangeEvent) => {
      if (trail) setShown(event);
    },
    /** Takes the rect at `index`, the highlight's place in the view's `highlights`. */
    onHighlightLayout: (event: HighlightLayoutEvent, index: number) => {
      if (!trail) return;
      const rect = highlight ? event.highlights.find((item) => item.index === index) : undefined;
      setLine(rect ? { right: rect.x + rect.width, top: rect.y } : null);
    },
    time: trail ? (
      <View
        pointerEvents="none"
        accessibilityElementsHidden={!inline}
        importantForAccessibility={inline ? "auto" : "no-hide-descendants"}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        style={{ position: "absolute", right: 0, top: inline?.top ?? 0, opacity: inline ? 1 : 0 }}
      >
        {/* A zero-width space in the bubble's own font sets the line box, so both baselines match. */}
        <Text
          accessibilityLabel={trail.time.mark.label}
          style={{
            fontFamily: trail.time.textStyle.fontFamily,
            fontSize: trail.time.textStyle.fontSize,
            lineHeight: trail.time.textStyle.lineHeight,
          }}
        >
          {"\u200B"}
          <Text style={{ fontSize: 11, color: trail.time.color, fontVariant: ["tabular-nums"] }}>
            {trail.time.mark.clock}
          </Text>
        </Text>
      </View>
    ) : null,
  };
}

export function HomeTrailMarkdownText(props: SelectableMarkdownTextProps) {
  const trail = useHomeTrail(props.markdown);
  if (!trail.hosted) return <SelectableMarkdownText {...props} />;
  return (
    <View style={trail.style}>
      <SelectableMarkdownText
        {...props}
        highlights={trail.highlight ? [trail.highlight] : undefined}
        onRenderedTextChange={trail.onRenderedTextChange}
        onHighlightLayout={(event) => trail.onHighlightLayout(event, 0)}
      />
      {trail.time}
    </View>
  );
}
