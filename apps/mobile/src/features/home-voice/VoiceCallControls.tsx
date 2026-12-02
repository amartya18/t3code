import { useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { Pressable } from "react-native";
import { useResolveClassNames } from "uniwind";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useVoiceClock } from "./useVoiceCall";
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

/** A text colour class's value, for what animates or draws its colour itself. */
export function useThemeColor(className: string): string {
  const { color } = useResolveClassNames(className);
  return typeof color === "string" ? color : "transparent";
}
