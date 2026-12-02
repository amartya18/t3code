import { useGT } from "gt-react-native";
import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";

import { voiceEngine } from "../../../modules/t3-voice-mode";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ORB_REACH, orbPose } from "./orbPose";
import type { CallPhase } from "./callPhase";
import { followMicLevel, micEnergy } from "./micLevel";
import { useThemeColor } from "./VoiceCallControls";

const POSE_MS = 280;
const SWELL_HALF_MS = 900;
const ARC_TURN_MS = 1400;
const RING_GAP = 8;
const RING_WIDTH = 6;
const PILL = 20;
const SATELLITE = 28;

export function CallOrb(props: {
  readonly size: number;
  readonly phase: CallPhase;
  readonly muted: boolean;
  readonly offline: boolean;
  readonly homeWorking: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const label = useOrbLabel(props.phase, props.offline);
  const pose = orbPose(props.phase, props);
  const ring = (props.size / 2) * ORB_REACH + RING_GAP;
  const stage = 2 * (ring + RING_WIDTH + SATELLITE);
  const orbScale = usePoseValue(pose.orbScale, reducedMotion);
  const orbOpacity = usePoseValue(pose.orbOpacity, reducedMotion);
  const ringRestOpacity = usePoseValue(pose.ringRestOpacity, reducedMotion);
  const swell = useSwell(pose.swellDepth, reducedMotion);
  const energy = useMicEnergy(pose.ringFollowsMic, reducedMotion);

  const orbStyle = useAnimatedStyle(() => ({
    transform: [{ scale: orbScale.value * swell.value }],
  }));
  const bodyStyle = useAnimatedStyle(() => ({ opacity: orbOpacity.value }));
  const ringStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, ringRestOpacity.value + energy.value),
    transform: [{ scale: reducedMotion ? 1 : 1 + 0.06 * energy.value }],
  }));

  return (
    <View style={{ width: stage, height: stage }} className="items-center justify-center">
      <Ring radius={ring} width={1.5} colorClassName="text-border" />
      {props.muted ? (
        <Ring radius={ring} width={2} colorClassName="text-warning-foreground" dashed />
      ) : (
        <Animated.View style={[StyleSheet.absoluteFill, ringStyle]}>
          <Ring radius={ring} width={RING_WIDTH} colorClassName="text-primary" />
        </Animated.View>
      )}
      <Animated.View
        accessible
        accessibilityRole="image"
        accessibilityLabel={label ?? undefined}
        style={[{ width: props.size, height: props.size }, orbStyle]}
      >
        <Animated.View style={bodyStyle}>
          <OrbBody size={props.size} grey={pose.orbTone === "grey"} />
        </Animated.View>
        {pose.thinkingArc ? <ThinkingArc size={props.size} reducedMotion={reducedMotion} /> : null}
      </Animated.View>
      <HomeSatellite working={props.homeWorking} at={ring + RING_WIDTH + SATELLITE / 2 + 4} />
    </View>
  );
}

export function useOrbLabel(phase: CallPhase | null, offline: boolean): string | null {
  const gt = useGT();
  if (offline) return gt("Reconnecting");
  switch (phase) {
    case null:
      return null;
    case "starting":
      return gt("Getting ready", { $context: "voice call state" });
    case "listening":
      return gt("Listening", { $context: "voice call state" });
    case "hearing":
    case "ducked":
      return gt("Hearing you", { $context: "voice call state" });
    case "thinking":
      return gt("Thinking", { $context: "voice call state" });
    case "speaking":
      return gt("Speaking", { $context: "voice call state" });
    case "ending":
      return gt("Ending", { $context: "voice call state" });
  }
}

function Ring(props: {
  readonly radius: number;
  readonly width: number;
  readonly colorClassName: string;
  readonly dashed?: boolean;
}) {
  const color = useThemeColor(props.colorClassName);
  const size = 2 * (props.radius + props.width);
  return (
    <View
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      className="items-center justify-center"
    >
      <Svg width={size} height={size}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={props.radius}
          stroke={color}
          strokeWidth={props.width}
          strokeDasharray={props.dashed === true ? [6, 6] : undefined}
          fill="none"
        />
      </Svg>
    </View>
  );
}

function OrbBody(props: { readonly size: number; readonly grey: boolean }) {
  const color = useThemeColor(props.grey ? "text-foreground-muted" : "text-foreground");
  const r = props.size / 2;
  return (
    <Svg width={props.size} height={props.size}>
      <Defs>
        <RadialGradient id="voice-orb" cx="42%" cy="38%" r="62%">
          <Stop offset="0" stopColor={color} stopOpacity={0.85} />
          <Stop offset="0.6" stopColor={color} stopOpacity={0.5} />
          <Stop offset="1" stopColor={color} stopOpacity={0.2} />
        </RadialGradient>
      </Defs>
      <Circle cx={r} cy={r} r={r} fill="url(#voice-orb)" />
    </Svg>
  );
}

function ThinkingArc(props: { readonly size: number; readonly reducedMotion: boolean }) {
  const color = useThemeColor("text-foreground");
  const turn = useSharedValue(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a UI-thread loop that runs only while this arc is shown
  useEffect(() => {
    if (props.reducedMotion) return;
    turn.set(withRepeat(withTiming(1, { duration: ARC_TURN_MS, easing: Easing.linear }), -1));
    return () => cancelAnimation(turn);
  }, [props.reducedMotion, turn]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 360}deg` }] }));
  const r = props.size / 2 - 2;
  const circumference = 2 * Math.PI * r;
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, style]}>
      <Svg width={props.size} height={props.size}>
        <Circle
          cx={props.size / 2}
          cy={props.size / 2}
          r={r}
          stroke={color}
          strokeOpacity={0.9}
          strokeWidth={4}
          strokeLinecap="round"
          strokeDasharray={[circumference * 0.12, circumference]}
          fill="none"
        />
      </Svg>
    </Animated.View>
  );
}

function HomeSatellite(props: { readonly working: boolean; readonly at: number }) {
  const gt = useGT();
  const reducedMotion = useReducedMotion();
  const opacity = useSharedValue(props.working ? 1 : 0);
  const scale = useSharedValue(1);
  const shown = useRef(props.working);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Home's run starting or ending starts a fixed-length UI-thread animation
  useEffect(() => {
    if (props.working === shown.current) return;
    shown.current = props.working;
    if (reducedMotion) {
      opacity.set(props.working ? 1 : 0);
      return;
    }
    if (props.working) {
      opacity.set(withTiming(1, { duration: POSE_MS }));
      return;
    }
    scale.set(withSequence(withTiming(1.35, { duration: 200 }), withTiming(1, { duration: 260 })));
    opacity.set(withDelay(460, withTiming(0, { duration: 400 })));
  }, [props.working, reducedMotion, opacity, scale]);
  const style = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ scale: scale.value }],
  }));
  const offset = props.at * Math.SQRT1_2;
  return (
    <View
      accessible={props.working}
      accessibilityLabel={props.working ? gt("Home is working") : undefined}
      accessibilityElementsHidden={!props.working}
      importantForAccessibility={props.working ? "yes" : "no-hide-descendants"}
      pointerEvents="none"
      style={{
        position: "absolute",
        width: SATELLITE,
        height: SATELLITE,
        transform: [{ translateX: offset }, { translateY: -offset }],
      }}
    >
      <Animated.View
        style={style}
        className="size-full items-center justify-center rounded-full border border-foreground-muted/40 bg-card shadow-sm"
      >
        <SymbolView
          name="house"
          size={15}
          tintColorClassName="accent-foreground"
          type="monochrome"
        />
      </Animated.View>
    </View>
  );
}

function usePoseValue(target: number, reducedMotion: boolean): SharedValue<number> {
  const value = useSharedValue(target);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new pose eases the orb there on the UI thread
  useEffect(() => {
    value.set(
      reducedMotion
        ? target
        : withTiming(target, { duration: POSE_MS, easing: Easing.out(Easing.cubic) }),
    );
  }, [target, reducedMotion, value]);
  return value;
}

function useSwell(depth: number, reducedMotion: boolean): SharedValue<number> {
  const swell = useSharedValue(1);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a UI-thread loop that runs only while the agent's audio plays
  useEffect(() => {
    if (depth === 0 || reducedMotion) {
      swell.set(withTiming(1, { duration: POSE_MS }));
      return;
    }
    const ease = Easing.inOut(Easing.sin);
    swell.set(
      withSequence(
        withTiming(1 - depth, { duration: SWELL_HALF_MS / 2, easing: ease }),
        withRepeat(withTiming(1 + depth, { duration: SWELL_HALF_MS, easing: ease }), -1, true),
      ),
    );
    return () => cancelAnimation(swell);
  }, [depth, reducedMotion, swell]);
  return swell;
}

function useMicEnergy(follows: boolean, reducedMotion: boolean): SharedValue<number> {
  const level = useSharedValue(0);
  const energy = useSharedValue(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native mic's level feeds the ring
  useEffect(() => (voiceEngine === null ? undefined : followMicLevel(voiceEngine, level)), [level]);
  useAnimatedReaction(
    () => (follows ? micEnergy(level.get()) : 0),
    (target, previous) => {
      if (target === previous) return;
      energy.set(reducedMotion ? target : withTiming(target, { duration: target > 0 ? 150 : 250 }));
    },
    [follows, reducedMotion],
  );
  return energy;
}

export function PillOrb(props: { readonly phase: CallPhase | null }) {
  const pose =
    props.phase === "hearing" || props.phase === "ducked"
      ? "heard"
      : props.phase === "speaking"
        ? "speaking"
        : "dim";
  const foreground = useThemeColor("text-foreground");
  const blue = useThemeColor("text-primary");
  const muted = useThemeColor("text-foreground-muted");
  const c = PILL / 2;
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={PILL} height={PILL}>
        <Defs>
          <RadialGradient id="voice-pill-orb" cx="42%" cy="38%" r="62%">
            <Stop offset="0" stopColor={foreground} stopOpacity={0.85} />
            <Stop offset="0.6" stopColor={foreground} stopOpacity={0.5} />
            <Stop offset="1" stopColor={foreground} stopOpacity={0.2} />
          </RadialGradient>
        </Defs>
        <Circle
          cx={c}
          cy={c}
          r={c - 1}
          stroke={pose === "heard" ? blue : muted}
          strokeOpacity={pose === "heard" ? 1 : 0.7}
          strokeWidth={pose === "heard" ? 2 : 1}
          fill="none"
        />
        {pose === "speaking" ? (
          <Circle cx={c} cy={c} r={c - 4} fill={foreground} fillOpacity={0.85} />
        ) : (
          <Circle cx={c} cy={c} r={c - 4} fill="url(#voice-pill-orb)" opacity={0.6} />
        )}
      </Svg>
    </View>
  );
}
