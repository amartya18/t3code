import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  FadeIn,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { CallStatus } from "./callStatus";

const STATUS_HOLD_MS = 400;
const STATUS_FADE_MS = 180;
const THINKING_BEAT_MS = 1200;
const STATUS_ENTERING = FadeIn.duration(STATUS_FADE_MS).reduceMotion(ReduceMotion.System);
const STATUS_FADE = { duration: STATUS_FADE_MS, reduceMotion: ReduceMotion.System };
const LEAVING_WORD = {
  call: "absolute inset-y-0 -inset-x-40 items-center justify-center",
  pill: "absolute inset-y-0 left-0 -right-40 items-start justify-center",
};

const LOOK: Record<CallStatus, { readonly dot: string; readonly word: string }> = {
  listening: { dot: "bg-foreground-muted", word: "text-foreground-muted" },
  hearing: { dot: "bg-primary-text", word: "text-foreground" },
  thinking: { dot: "bg-foreground-muted", word: "text-foreground-muted" },
  speaking: { dot: "bg-foreground", word: "text-foreground" },
  ducked: { dot: "bg-primary-text", word: "text-foreground-muted" },
  ending: { dot: "bg-foreground-muted", word: "text-foreground-muted" },
  muted: { dot: "bg-warning-foreground", word: "text-warning-foreground" },
  reconnecting: { dot: "bg-foreground-muted", word: "text-foreground-muted" },
};

export function useSteadyStatus(status: CallStatus | null): CallStatus | null {
  const [shown, setShown] = useState(status);
  const shownAtMs = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: a word holds before the next replaces it
  useEffect(() => {
    if (status === shown) return;
    const timer = setTimeout(
      () => {
        shownAtMs.current = Date.now();
        setShown(status);
      },
      Math.max(0, shownAtMs.current + STATUS_HOLD_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [status, shown]);
  return shown;
}

export function useStatusWord(): (status: CallStatus) => string {
  const gt = useGT();
  return (status) => {
    switch (status) {
      case "listening":
        return gt("Listening", { $context: "voice call status" });
      case "hearing":
        return gt("Hearing you");
      case "thinking":
        return gt("Thinking", { $context: "voice call status" });
      case "speaking":
      case "ducked":
        return gt("Speaking", { $context: "voice call status" });
      case "ending":
        return gt("Ending", { $context: "voice call status" });
      case "muted":
        return gt("Muted");
      case "reconnecting":
        return gt("Reconnecting");
    }
  };
}

interface ShownWord {
  readonly status: CallStatus;
  readonly id: number;
}

/** A new word fades in as the old one fades out, drawn over the new word's place. */
export function StatusCrossfade(props: {
  readonly status: CallStatus;
  readonly size: "call" | "pill";
  readonly firstFades: boolean;
}) {
  const [words, setWords] = useState<{
    readonly current: ShownWord;
    readonly leaving: ShownWord | null;
  }>({ current: { status: props.status, id: 0 }, leaving: null });
  if (props.status !== words.current.status) {
    setWords({
      current: { status: props.status, id: words.current.id + 1 },
      leaving: words.current,
    });
  }
  const { leaving } = words;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: the old word goes once it has faded out
  useEffect(() => {
    if (leaving === null) return;
    const timer = setTimeout(
      () => setWords((shown) => (shown.leaving === leaving ? { ...shown, leaving: null } : shown)),
      STATUS_FADE_MS,
    );
    return () => clearTimeout(timer);
  }, [leaving]);
  return (
    <View className="min-w-0 shrink">
      {leaving === null ? null : (
        <FadingWord
          key={leaving.id}
          status={leaving.status}
          size={props.size}
          leaving
          fadeIn={false}
        />
      )}
      <FadingWord
        key={words.current.id}
        status={words.current.status}
        size={props.size}
        leaving={false}
        fadeIn={props.firstFades || words.current.id > 0}
      />
    </View>
  );
}

function FadingWord(props: {
  readonly status: CallStatus;
  readonly size: "call" | "pill";
  readonly leaving: boolean;
  readonly fadeIn: boolean;
}) {
  const opacity = useSharedValue(props.fadeIn ? 0 : 1);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a UI-thread fade that runs when the word comes or goes
  useEffect(() => {
    opacity.set(withTiming(props.leaving ? 0 : 1, STATUS_FADE));
  }, [opacity, props.leaving]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  return (
    <Animated.View
      style={style}
      className={props.leaving ? LEAVING_WORD[props.size] : undefined}
      pointerEvents="none"
      accessibilityElementsHidden={props.leaving}
      importantForAccessibility={props.leaving ? "no-hide-descendants" : "auto"}
    >
      <StatusWord status={props.status} size={props.size} />
    </Animated.View>
  );
}

function StatusWord(props: { readonly status: CallStatus; readonly size: "call" | "pill" }) {
  const word = useStatusWord();
  const look = LOOK[props.status];
  const call = props.size === "call";
  return (
    <View className={cn("flex-row items-center", call ? "gap-2" : "gap-1.5")}>
      {call ? <View className={cn("size-2 rounded-full", look.dot)} /> : null}
      <View className="min-w-0 shrink">
        <Text numberOfLines={1} className={cn(call ? "text-base" : "text-xs", look.word)}>
          {word(props.status)}
        </Text>
        {props.status === "thinking" ? <ThinkingDots /> : null}
      </View>
    </View>
  );
}

export function CallStatusLine(props: {
  readonly status: CallStatus;
  readonly homeWorking: boolean;
  readonly queued: number;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const word = useStatusWord();
  const reconnecting = props.status === "reconnecting";
  const homeWorking = props.homeWorking && !reconnecting;
  const label = homeWorking
    ? gt("{status}, and Home is working", { status: word(props.status) })
    : word(props.status);
  return (
    <View className="gap-1 px-4">
      <View className="min-h-7 flex-row items-center gap-3">
        <View className="min-w-0 flex-1" />
        <View className="min-w-0 shrink" accessible accessibilityLabel={label}>
          <StatusCrossfade status={props.status} size="call" firstFades />
        </View>
        <View className="min-w-0 flex-1 items-start">
          {homeWorking ? <HomeChip afterDots={props.status === "thinking"} /> : null}
        </View>
      </View>
      {reconnecting ? (
        <View className="flex-row items-center gap-3 self-center">
          {props.queued > 0 ? (
            <Text numberOfLines={1} className="min-w-0 shrink text-xs text-foreground-muted">
              {gt("{count} waiting to send", { count: props.queued })}
            </Text>
          ) : null}
          <Pressable accessibilityRole="button" hitSlop={8} onPress={props.onRetry}>
            <Text className="text-xs text-primary-text">{gt("Retry")}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function HomeChip(props: { readonly afterDots: boolean }) {
  const gt = useGT();
  const [fits, setFits] = useState(false);
  return (
    <Animated.View
      entering={STATUS_ENTERING}
      className={cn("flex-row items-center gap-1 self-stretch", props.afterDots ? "pl-4" : "pl-3")}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <SymbolView name="house" size={12} tintColorClassName="accent-icon-muted" type="monochrome" />
      <View className="flex-1 justify-center self-stretch">
        <Text
          className={cn("absolute inset-x-0 text-xs text-foreground-muted", !fits && "opacity-0")}
          onTextLayout={(event) => setFits(event.nativeEvent.lines.length === 1)}
        >
          {gt("Home is working")}
        </Text>
      </View>
    </Animated.View>
  );
}

function ThinkingDots() {
  const reducedMotion = useReducedMotion();
  const beat = useSharedValue(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a UI-thread animation that runs only while thinking shows
  useEffect(() => {
    if (reducedMotion) return;
    beat.set(withRepeat(withTiming(1, { duration: THINKING_BEAT_MS, easing: Easing.linear }), -1));
    return () => cancelAnimation(beat);
  }, [beat, reducedMotion]);
  return (
    <View className="absolute inset-y-0 left-full ml-1 flex-row items-center gap-1 pt-1">
      {[0, 1, 2].map((index) => (
        <ThinkingDot key={index} index={index} beat={beat} still={reducedMotion} />
      ))}
    </View>
  );
}

function ThinkingDot(props: {
  readonly index: number;
  readonly beat: SharedValue<number>;
  readonly still: boolean;
}) {
  const { index, beat, still } = props;
  const style = useAnimatedStyle(() => {
    if (still) return { opacity: 0.6 };
    const at = (beat.value - index * 0.2 + 1) % 1;
    return { opacity: 0.25 + 0.75 * (0.5 - 0.5 * Math.cos(2 * Math.PI * at)) };
  });
  return <Animated.View style={style} className="size-1 rounded-full bg-foreground-muted" />;
}
