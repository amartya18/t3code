import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable } from "react-native";
import { useResolveClassNames } from "uniwind";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { callStatus, type CallStatus } from "./callFloor";
import { useVoiceClock, useVoiceConnection } from "./useVoiceCall";
import { voiceEngineAtom, voicePhaseAtom } from "./useVoiceSpeech";
import { VoiceCallSymbol } from "./VoiceCallSymbol";
import { VOICE_ENGINE_SUPPORT } from "./voiceEngine";
import {
  endVoiceSession,
  toggleVoiceMuted,
  toggleVoiceSpeaker,
  type VoiceSession,
} from "./voiceSession";
import type { VoiceEngineStatus } from "./voiceSpeech";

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
        props.raised ? "border border-border-subtle bg-card shadow-sm" : "bg-foreground/12",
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
        props.muted ? "bg-warning" : "bg-foreground/12",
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
        props.on ? "bg-foreground" : "bg-foreground/12",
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

/** "Voice · 0:12", or with `status` in front of the clock in place of "Voice". */
export function VoiceClockTitle(props: {
  readonly session: VoiceSession;
  readonly className: string;
  readonly status?: string | null;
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
  return <RunningClock liveAtMs={liveAtMs} status={props.status ?? null} className={className} />;
}

function RunningClock(props: {
  readonly liveAtMs: number;
  readonly status: string | null;
  readonly className: string;
}) {
  const gt = useGT();
  const clock = useVoiceClock(props.liveAtMs);
  return (
    <AppText accessibilityRole="header" numberOfLines={1} className={props.className}>
      {props.status === null
        ? gt("Voice · {clock}", { clock })
        : gt("{status} · {clock}", {
            status: props.status,
            clock,
            $context: "voice call title: who has the floor, then the call's running time",
          })}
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

const MIN_STATUS_MS = 400;

/** The floor word's status and the phase its circle draws, held together long enough to read. */
export function useCallStatus(session: VoiceSession) {
  const phase = useAtomValue(voicePhaseAtom);
  const { offline } = useVoiceConnection(session.thread);
  const status = callStatus(phase, { offline, muted: session.muted });
  const [held, setHeld] = useState(() => ({ status, phase, atMs: Date.now() }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: each word stays up long enough to read
  useEffect(() => {
    if (status === held.status && phase === held.phase) return;
    const sameWord = status === held.status;
    const timer = setTimeout(
      () => setHeld(sameWord ? { ...held, phase } : { status, phase, atMs: Date.now() }),
      sameWord ? 0 : Math.max(0, held.atMs + MIN_STATUS_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [status, phase, held]);
  return status === held.status ? { status, phase } : { status: held.status, phase: held.phase };
}

export function useCallStatusLabel(status: CallStatus | null): string | null {
  const gt = useGT();
  const engine = useAtomValue(voiceEngineAtom);
  switch (status) {
    case null:
      return null;
    case "offline":
      return gt("Reconnecting");
    case "engineNote":
      return engine === null ? null : engineTitle(gt, engine);
    case "muted":
      return gt("Muted");
    case "listening":
      return gt("Listening", {
        $context: "voice call status: the agent waits for the user to talk",
      });
    case "hearing":
      return gt("Hearing you", { $context: "voice call status: the agent hears the user talking" });
    case "thinking":
      return gt("Thinking", { $context: "voice call status: the agent works on its reply" });
    case "speaking":
      return gt("Speaking", { $context: "voice call status: the agent is talking" });
    case "ending":
      return gt("Ending", {
        $context: "voice call status: the agent says goodbye and the call closes",
      });
  }
}

/** Where the on-device voice stands while it isn't simply listening, in a few words. */
export function engineTitle(
  gt: ReturnType<typeof useGT>,
  engine: VoiceEngineStatus,
): string | null {
  switch (engine.kind) {
    case "downloading":
      return gt("Downloading voice · {percent}%", { percent: Math.floor(engine.fraction * 100) });
    case "downloadFailed":
      return gt("Voice download failed");
    case "micDenied":
      return gt("Microphone access is off");
    case "interrupted":
      return gt("Paused while another app uses audio");
    case "failed":
      return gt("Voice stopped working");
    case "checking":
    case "starting":
      return gt("Loading voice models…");
    case "listening":
      return null;
  }
}
