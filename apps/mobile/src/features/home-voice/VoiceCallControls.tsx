import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useEffect, useRef } from "react";
import { Pressable, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  interpolateColor,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useResolveClassNames } from "uniwind";

import { voiceEngine } from "../../../modules/t3-voice-mode";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { CallPhase } from "./callPhase";
import { followMicLevel, micWaveEnergy, SWEEPS, waveBar, waveVoices } from "./callWave";
import { useVoiceClock } from "./useVoiceCall";
import { voiceSentAtom } from "./useVoiceSpeech";
import { logWave, WAVE_LOG } from "./waveLog";
import { VoiceCallSymbol } from "./VoiceCallSymbol";
import { VOICE_ENGINE_SUPPORT } from "./voiceEngine";
import {
  endVoiceSession,
  toggleVoiceMuted,
  toggleVoiceSpeaker,
  type VoiceSession,
} from "./voiceSession";

export function CircleButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly size: number;
  readonly raised?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      hitSlop={4}
      onPress={props.onPress}
      style={{ width: props.size, height: props.size }}
      className={cn(
        "items-center justify-center rounded-full active:opacity-70",
        props.raised ? "border border-border-subtle bg-card shadow-sm" : "bg-subtle-strong",
      )}
    >
      <SymbolView
        name={props.icon}
        size={Math.round(props.size * 0.42)}
        tintColorClassName="accent-foreground"
        type="monochrome"
      />
    </Pressable>
  );
}

export function SessionSettingsButton(props: { readonly size: number; readonly raised?: boolean }) {
  const gt = useGT();
  const navigation = useNavigation();
  return (
    <CircleButton
      icon="gearshape"
      label={gt("Session settings")}
      size={props.size}
      raised={props.raised}
      onPress={() => navigation.navigate("VoiceSessionSettings")}
    />
  );
}

export function MuteButton(props: { readonly muted: boolean; readonly size: number }) {
  const gt = useGT();
  const iconSize = Math.round(props.size * 0.42);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.muted ? gt("Unmute") : gt("Mute")}
      accessibilityState={{ selected: props.muted }}
      hitSlop={4}
      onPress={() => {
        void Haptics.selectionAsync();
        toggleVoiceMuted();
      }}
      style={{ width: props.size, height: props.size }}
      className={cn(
        "items-center justify-center rounded-full active:opacity-70",
        props.muted ? "bg-warning" : "bg-subtle-strong",
      )}
    >
      {props.muted ? (
        <VoiceCallSymbol
          name="micOff"
          size={iconSize}
          tintColorClassName="accent-warning-foreground"
        />
      ) : (
        <SymbolView
          name="mic"
          size={iconSize}
          tintColorClassName="accent-foreground"
          type="monochrome"
        />
      )}
    </Pressable>
  );
}

export function SpeakerButton(props: { readonly on: boolean; readonly size: number }) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("Speaker")}
      accessibilityState={{ selected: props.on }}
      hitSlop={4}
      onPress={() => {
        void Haptics.selectionAsync();
        toggleVoiceSpeaker();
      }}
      style={{ width: props.size, height: props.size }}
      className={cn(
        "items-center justify-center rounded-full active:opacity-70",
        props.on ? "bg-foreground" : "bg-subtle-strong",
      )}
    >
      <VoiceCallSymbol
        name="speaker"
        size={Math.round(props.size * 0.42)}
        tintColorClassName={props.on ? "accent-card" : "accent-foreground"}
      />
    </Pressable>
  );
}

export function VoiceClockTitle(props: {
  readonly session: VoiceSession;
  readonly className: string;
}) {
  const gt = useGT();
  const liveAtMs =
    props.session.liveAtMs ??
    (VOICE_ENGINE_SUPPORT === "available" ? null : props.session.startedAtMs);
  const className = cn("tabular-nums text-foreground", props.className);
  if (liveAtMs === null) {
    return (
      <AppText accessibilityRole="header" numberOfLines={1} className={className}>
        {gt("Voice · Getting ready")}
      </AppText>
    );
  }
  return <RunningClock liveAtMs={liveAtMs} className={className} />;
}

function RunningClock(props: { readonly liveAtMs: number; readonly className: string }) {
  const gt = useGT();
  const clock = useVoiceClock(props.liveAtMs);
  return (
    <AppText accessibilityRole="header" numberOfLines={1} className={props.className}>
      {gt("Voice · {clock}", { clock })}
    </AppText>
  );
}

/** Ends the session; the only way a session ends. */
export function HangUpButton(props: { readonly size: number }) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("End voice session")}
      hitSlop={4}
      onPress={() => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        endVoiceSession();
      }}
      style={{ width: props.size, height: props.size }}
      className="items-center justify-center rounded-full bg-danger-foreground active:opacity-70"
    >
      <VoiceCallSymbol name="hangUp" size={Math.round(props.size * 0.4)} tintColor="#ffffff" />
    </Pressable>
  );
}

const WAVE_PERIOD_MS = 900;
const AGENT_PERIOD_MS = 2400;
const SWEEP_PASS_MS = 900;

/** The wave's shared values, so the call's glow can follow the same voice. */
export interface VoiceWave {
  readonly energy: SharedValue<number>;
  readonly ripple: SharedValue<number>;
  readonly agent: SharedValue<number>;
  readonly agentRipple: SharedValue<number>;
  readonly sweep: SharedValue<number>;
}

/**
 * Moves the wave with whoever has the floor. Amar's side follows the engine's raw mic level, not
 * voice detection, so it reacts within one tap buffer; the agent's side is a synthetic swing, since
 * the engine doesn't report the agent's level.
 */
export function useVoiceWave(
  where: "call" | "pill",
  callPhase: CallPhase | null,
  resting: boolean,
): VoiceWave {
  const reducedMotion = useReducedMotion();
  const { mic, agent: agentTarget } = waveVoices(callPhase, resting);
  const level = useSharedValue(0);
  const energy = useSharedValue(0);
  const ripple = useSharedValue(0);
  const agent = useSharedValue(0);
  const agentRipple = useSharedValue(0);
  const sweep = useSharedValue(SWEEPS);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native mic's level feeds the wave
  useEffect(() => {
    if (resting) return;
    if (WAVE_LOG) logWave(where, "shown");
    const stop = voiceEngine === null ? undefined : followMicLevel(voiceEngine, level);
    return () => {
      stop?.();
      level.set(0);
      if (WAVE_LOG) logWave(where, "hidden");
    };
  }, [level, where, resting]);
  useAnimatedReaction(
    () => micWaveEnergy(level.get()) * mic,
    (target, previous) => {
      if (target === previous) return;
      if (WAVE_LOG && target > 0 !== (previous !== null && previous > 0)) {
        runOnJS(logWave)(where, target > 0 ? "moving" : "resting");
      }
      if (target > 0 && !previous) {
        cancelAnimation(sweep);
        sweep.set(SWEEPS);
        if (!reducedMotion) {
          ripple.set(
            withRepeat(
              withTiming(ripple.get() + 1, { duration: WAVE_PERIOD_MS, easing: Easing.linear }),
              -1,
            ),
          );
        }
      }
      if (target === 0) cancelAnimation(ripple);
      energy.set(reducedMotion ? target : withTiming(target, { duration: target > 0 ? 150 : 250 }));
    },
    [reducedMotion, where, mic],
  );
  useAnimatedReaction(
    () => agentTarget,
    (target, previous) => {
      if (target === previous) return;
      if (target > 0 && !previous && !reducedMotion) {
        agentRipple.set(
          withRepeat(
            withTiming(agentRipple.get() + 1, { duration: AGENT_PERIOD_MS, easing: Easing.linear }),
            -1,
          ),
        );
      }
      if (target === 0) cancelAnimation(agentRipple);
      agent.set(reducedMotion ? target : withTiming(target, { duration: 250 }));
    },
    [reducedMotion, agentTarget],
  );
  return { energy, ripple, agent, agentRipple, sweep };
}

/** Runs the wave's highlight across it twice for each line Amar sends, then lets it rest. */
export function useSendSweep(wave: VoiceWave) {
  const sent = useAtomValue(voiceSentAtom);
  const reducedMotion = useReducedMotion();
  const swept = useRef(sent);
  const { sweep } = wave;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a sent line starts a fixed-length UI-thread animation
  useEffect(() => {
    if (sent === swept.current) return;
    swept.current = sent;
    if (sent === null || reducedMotion) return;
    sweep.set(0);
    if (WAVE_LOG) logWave("call", "send sweep");
    sweep.set(
      withTiming(SWEEPS, { duration: SWEEPS * SWEEP_PASS_MS, easing: Easing.linear }, (done) => {
        if (WAVE_LOG) runOnJS(logWave)("call", done === true ? "sweep done" : "sweep cut");
      }),
    );
  }, [sent, reducedMotion, sweep]);
}

/**
 * A dotted wave. Bars rest at their heights, or as dots `dot` tall when given, and swing up in blue
 * while Amar talks and in the foreground colour while the agent speaks.
 */
export function VoiceWaveform(props: {
  readonly heights: ReadonlyArray<number>;
  readonly wave: VoiceWave;
  readonly dot?: number;
}) {
  const grey = useThemeColor("text-foreground-muted");
  const neutral = useThemeColor("text-foreground");
  const blue = useThemeColor("text-primary");
  return (
    <View
      className="flex-row items-center gap-[3px]"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {props.heights.map((height, index) => (
        <WaveBar
          // oxlint-disable-next-line react/no-array-index-key -- a fixed decoration
          key={index}
          height={height}
          index={index}
          count={props.heights.length}
          rest={props.dot === undefined ? 1 : Math.min(1, props.dot / height)}
          peak={props.dot === undefined ? 1.8 : 1}
          wave={props.wave}
          grey={grey}
          neutral={neutral}
          blue={blue}
        />
      ))}
    </View>
  );
}

/** A text colour class's value, for what animates or draws its colour itself. */
export function useThemeColor(className: string): string {
  const { color } = useResolveClassNames(className);
  return typeof color === "string" ? color : "transparent";
}

function WaveBar(props: {
  readonly height: number;
  readonly index: number;
  readonly count: number;
  readonly rest: number;
  readonly peak: number;
  readonly wave: VoiceWave;
  readonly grey: string;
  readonly neutral: string;
  readonly blue: string;
}) {
  const { index, count, rest, peak, grey, neutral, blue } = props;
  const { energy, ripple, agent, agentRipple, sweep } = props.wave;
  const style = useAnimatedStyle(() => {
    const bar = waveBar(
      {
        energy: energy.value,
        ripple: ripple.value,
        agent: agent.value,
        agentRipple: agentRipple.value,
        sweep: sweep.value,
      },
      index,
      count,
      rest,
      peak,
    );
    const under = interpolateColor(bar.agent, [0, 1], [grey, neutral]);
    return {
      transform: [{ scaleY: bar.scale }],
      backgroundColor: interpolateColor(bar.mic, [0, 1], [under, blue]),
    };
  });
  return (
    <Animated.View style={[{ height: props.height, width: 3 }, style]} className="rounded-full" />
  );
}
