import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { isHomeThreadId } from "@t3tools/contracts/home";
import type { SFSymbol } from "expo-symbols";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  interpolateColor,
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
import { AppText } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { micWaveEnergy, smoothMicLevel, SWEEPS, waveBar, type WaveMoment } from "./callWave";
import { liveVoice } from "./liveVoice";
import { voiceSpeechAtom } from "./useVoiceSpeech";
import { VoiceCallSymbol } from "./VoiceCallSymbol";
import { endVoiceSession, updateVoiceSession, type VoiceSession } from "./voiceSession";

const TONES = {
  plain: { button: "bg-subtle-strong", icon: "accent-foreground" },
  raised: { button: "border border-border-subtle bg-card shadow-sm", icon: "accent-foreground" },
  on: { button: "bg-foreground", icon: "accent-card" },
  muted: { button: "bg-warning", icon: "accent-warning-foreground" },
  danger: { button: "bg-danger-foreground", icon: "accent-white" },
} as const;

export function CallButton(props: {
  readonly icon: SFSymbol;
  readonly label: string;
  readonly size: number;
  readonly tone?: keyof typeof TONES;
  readonly selected?: boolean;
  readonly onPress: () => void;
}) {
  const tone = TONES[props.tone ?? "plain"];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      hitSlop={4}
      onPress={() => {
        void Haptics.selectionAsync();
        props.onPress();
      }}
      style={{ width: props.size, height: props.size }}
      className={cn("items-center justify-center rounded-full active:opacity-70", tone.button)}
    >
      <VoiceCallSymbol
        name={props.icon}
        size={Math.round(props.size * 0.42)}
        tintColorClassName={tone.icon}
      />
    </Pressable>
  );
}

export function SessionSettingsButton(props: {
  readonly size: number;
  readonly tone?: keyof typeof TONES;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  return (
    <CallButton
      {...props}
      icon="gearshape"
      label={gt`Session settings`}
      onPress={() => navigation.navigate("VoiceSessionSettings")}
    />
  );
}

export function MuteButton(props: { readonly muted: boolean; readonly size: number }) {
  const gt = useGT();
  return (
    <CallButton
      icon={props.muted ? "mic.slash.fill" : "mic"}
      label={props.muted ? gt`Unmute` : gt`Mute`}
      size={props.size}
      tone={props.muted ? "muted" : "plain"}
      selected={props.muted}
      onPress={() => updateVoiceSession(({ muted }) => ({ muted: !muted }))}
    />
  );
}

export function SpeakerButton(props: { readonly on: boolean; readonly size: number }) {
  const gt = useGT();
  return (
    <CallButton
      icon="speaker.wave.2"
      label={gt`Speaker`}
      size={props.size}
      tone={props.on ? "on" : "plain"}
      selected={props.on}
      onPress={() => updateVoiceSession(({ speaker }) => ({ speaker: !speaker }))}
    />
  );
}

export function HangUpButton(props: { readonly size: number }) {
  const gt = useGT();
  return (
    <CallButton
      icon="phone.down.fill"
      label={gt`End voice session`}
      size={props.size}
      tone="danger"
      onPress={endVoiceSession}
    />
  );
}

function clock(elapsedMs: number): string {
  const total = Math.max(0, Math.floor(elapsedMs / 1000));
  const seconds = String(total % 60).padStart(2, "0");
  return `${Math.floor(total / 60)}:${seconds}`;
}

export function VoiceClockTitle(props: {
  readonly session: VoiceSession;
  readonly className: string;
}) {
  const gt = useGT();
  const { liveAtMs, call, peer } = props.session;
  const [now, setNow] = useState(Date.now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a wall clock is an external system
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <AppText
      accessibilityRole="header"
      numberOfLines={1}
      className={cn("tabular-nums text-foreground", props.className)}
    >
      {liveAtMs !== null
        ? isHomeThreadId(peer.threadId)
          ? gt`Voice · ${{ clock: clock(now - liveAtMs) }}`
          : `${peer.name} · ${clock(now - liveAtMs)}`
        : call === null
          ? gt`Voice · Getting ready`
          : gt`Connecting…`}
    </AppText>
  );
}

const WAVE_PERIOD_MS = 900;
const SWEEP_PASS_MS = 900;

export type VoiceWave = { readonly [Key in keyof WaveMoment]: SharedValue<number> };

export function useVoiceWave(): VoiceWave {
  const reducedMotion = useReducedMotion();
  const level = useSharedValue(0);
  const energy = useSharedValue(0);
  const phase = useSharedValue(0);
  const sweep = useSharedValue(SWEEPS);
  const sent = useAtomValue(voiceSpeechAtom)?.own?.messageId;
  const swept = useRef(sent);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native mic's level feeds the wave
  useEffect(() => {
    let smoothed = 0;
    let lastAtMs = 0;
    const hear = (event: { readonly level: number; readonly atMs: number }) => {
      smoothed = smoothMicLevel(smoothed, event.level, event.atMs - lastAtMs);
      lastAtMs = event.atMs;
      level.set(smoothed);
    };
    const subscriptions = [
      voiceEngine?.addListener("micLevel", hear),
      liveVoice?.addListener("micLevel", hear),
    ];
    return () => subscriptions.forEach((subscription) => subscription?.remove());
  }, [level]);

  useAnimatedReaction(
    () => micWaveEnergy(level.get()),
    (target, previous) => {
      if (target === previous) return;
      if (target > 0 && !previous) {
        cancelAnimation(sweep);
        sweep.set(SWEEPS);
        if (!reducedMotion) {
          const turn = { duration: WAVE_PERIOD_MS, easing: Easing.linear };
          phase.set(withRepeat(withTiming(phase.get() + 1, turn), -1));
        }
      }
      if (target === 0) cancelAnimation(phase);
      energy.set(reducedMotion ? target : withTiming(target, { duration: target > 0 ? 150 : 250 }));
    },
    [reducedMotion],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a sent line starts a fixed-length UI-thread animation
  useEffect(() => {
    if (sent === undefined || sent === swept.current) return;
    swept.current = sent;
    if (reducedMotion) return;
    sweep.set(0);
    sweep.set(withTiming(SWEEPS, { duration: SWEEPS * SWEEP_PASS_MS, easing: Easing.linear }));
  }, [sent, reducedMotion, sweep]);

  return { energy, phase, sweep };
}

export function MicWaveform(props: {
  readonly heights: ReadonlyArray<number>;
  readonly wave: VoiceWave;
  readonly dot?: number;
}) {
  const { heights, wave, dot } = props;
  return (
    <View
      className="flex-row items-center gap-[3px]"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {heights.map((height, index) => (
        <WaveBar
          // oxlint-disable-next-line react/no-array-index-key -- a fixed decoration
          key={index}
          height={height}
          index={index}
          count={heights.length}
          rest={dot === undefined ? 1 : Math.min(1, dot / height)}
          peak={dot === undefined ? 1.8 : 1}
          wave={wave}
        />
      ))}
    </View>
  );
}

export function useThemeColor(className: string): string {
  return String(useResolveClassNames(className).color ?? "transparent");
}

function WaveBar(props: {
  readonly height: number;
  readonly index: number;
  readonly count: number;
  readonly rest: number;
  readonly peak: number;
  readonly wave: VoiceWave;
}) {
  const { height, index, count, rest, peak } = props;
  const { energy, phase, sweep } = props.wave;
  const grey = useThemeColor("text-foreground-muted");
  const blue = useThemeColor("text-primary");
  const style = useAnimatedStyle(() => {
    const moment = { energy: energy.value, phase: phase.value, sweep: sweep.value };
    const { scale, tint } = waveBar(moment, { index, count, rest, peak });
    return {
      transform: [{ scaleY: scale }],
      backgroundColor: interpolateColor(tint, [0, 1], [grey, blue]),
    };
  });
  return <Animated.View style={[{ height, width: 3 }, style]} className="rounded-full" />;
}
