import { useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useEffect } from "react";
import { Linking, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { useRetryEnvironment } from "../connection/useRetryEnvironment";
import { CALL_WAVE, callGlow } from "./callWave";
import {
  retryVoiceEngine,
  useVoiceOffline,
  useVoiceThread,
  voiceSpeechAtom,
  type VoiceSpeechView,
} from "./useVoiceSpeech";
import {
  CallButton,
  HangUpButton,
  MicWaveform,
  MuteButton,
  SessionSettingsButton,
  SpeakerButton,
  useThemeColor,
  useVoiceWave,
  VoiceClockTitle,
  type VoiceWave,
} from "./VoiceCallControls";
import { voiceSessionAtom, type VoiceSession } from "./voiceSession";
import { useCallLog, VoiceTranscriptList } from "./VoiceTranscriptList";
import { voiceTranscript } from "./voiceTranscript";

export function VoiceCallScreen() {
  const session = useAtomValue(voiceSessionAtom);
  const navigation = useNavigation();
  const focused = useIsFocused();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the router owns this screen; hanging up, or a restored route with no call, closes it
  useEffect(() => {
    if (session === null && focused && navigation.canGoBack()) navigation.goBack();
  }, [session, focused, navigation]);
  if (session === null) return null;
  return <VoiceCall session={session} />;
}

function VoiceCall(props: { readonly session: VoiceSession }) {
  const { session } = props;
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  return (
    <View className="flex-1 bg-screen" style={{ paddingTop: insets.top + 8 }}>
      <View className="flex-row items-center justify-between px-4">
        <CallButton
          icon="chevron.down"
          label={gt`Minimize`}
          size={44}
          tone="raised"
          onPress={() => navigation.goBack()}
        />
        <VoiceClockTitle session={session} className="font-t3-bold text-lg" />
        {session.live ? (
          <View className="size-11" />
        ) : (
          <SessionSettingsButton size={44} tone="raised" />
        )}
      </View>
      {session.live ? (
        <>
          <VoiceTranscriptList
            lines={session.live.lines}
            environmentId={session.thread.environmentId}
          />
          <View className="px-6">
            <Note>
              {session.live.paused
                ? gt`Paused while another app uses audio`
                : session.live.repeat
                  ? gt`Repeated request held. To send it again, rephrase it or type it in Main.`
                  : gt`GPT-Live`}
            </Note>
          </View>
        </>
      ) : (
        <VoiceTranscript session={session} />
      )}
      <CallControls session={session} paddingBottom={Math.max(insets.bottom, 16) + 8} />
    </View>
  );
}

function CallControls(props: { readonly session: VoiceSession; readonly paddingBottom: number }) {
  const { session, paddingBottom } = props;
  const wave = useVoiceWave();
  return (
    <View className="pt-5" style={{ paddingBottom }}>
      <CallGlow wave={wave} />
      <View className="flex-row items-center justify-between px-7">
        <View className="flex-row gap-3">
          <SpeakerButton on={session.speaker} size={58} />
          <MuteButton muted={session.muted} size={58} />
        </View>
        <MicWaveform heights={CALL_WAVE} wave={wave} dot={3} />
        <HangUpButton size={58} />
      </View>
    </View>
  );
}

function CallGlow(props: { readonly wave: VoiceWave }) {
  const blue = useThemeColor("text-primary");
  const { energy, phase, sweep } = props.wave;
  const style = useAnimatedStyle(() => {
    const glow = callGlow({ energy: energy.value, phase: phase.value, sweep: sweep.value });
    return { opacity: glow.opacity, transform: [{ scaleY: glow.scale }] };
  });
  return (
    <Animated.View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { transformOrigin: "bottom" }, style]}
    >
      <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 100 100">
        <Defs>
          <RadialGradient id="voice-call-glow" cx="50%" cy="100%" rx="60%" ry="100%">
            <Stop offset="0" stopColor={blue} stopOpacity={0.55} />
            <Stop offset="0.45" stopColor={blue} stopOpacity={0.18} />
            <Stop offset="0.75" stopColor={blue} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect width="100" height="100" fill="url(#voice-call-glow)" />
      </Svg>
    </Animated.View>
  );
}

function VoiceTranscript(props: { readonly session: VoiceSession }) {
  const { thread, call } = props.session;
  const { messages, tools } = useCallLog(useVoiceThread(props.session));
  const speech = useAtomValue(voiceSpeechAtom);
  const opener = { id: "opener", kind: "agent" as const, text: call?.opener ?? "", unheard: "" };
  const lines = [
    ...(call === null ? [] : [opener]),
    ...voiceTranscript(messages, tools, speech?.engine.kind === "listening" ? speech : null),
  ];

  return (
    <>
      <VoiceTranscriptList lines={lines} environmentId={thread.environmentId} />
      <View className="gap-1 px-6">
        {speech === null ? null : <EngineNote engine={speech.engine} />}
        <OfflineNote thread={thread} />
      </View>
    </>
  );
}

function OfflineNote(props: { readonly thread: VoiceSession["thread"] }) {
  const gt = useGT();
  const retry = useRetryEnvironment();
  if (!useVoiceOffline(props.thread)) return null;
  return (
    <Note action={gt`Retry`} onPress={() => void retry(props.thread.environmentId)}>
      {gt`Reconnecting`}
    </Note>
  );
}

function Note(props: {
  readonly children: string;
  readonly action?: string;
  readonly onPress?: () => void;
}) {
  return (
    <Text className="text-xs text-foreground-muted">
      {props.children}
      {props.action === undefined ? null : (
        <>
          {" · "}
          <Text
            accessibilityRole="button"
            className="text-xs text-primary-text"
            onPress={props.onPress}
          >
            {props.action}
          </Text>
        </>
      )}
    </Text>
  );
}

function EngineNote(props: { readonly engine: VoiceSpeechView["engine"] }) {
  const gt = useGT();
  const { engine } = props;
  switch (engine.kind) {
    case "downloading": {
      const percent = Math.floor(engine.fraction * 100);
      return (
        <LoadingNote
          title={gt`Downloading voice · ${{ percent }}%`}
          detail={gt`About 700 MB, once. Use Wi-Fi if you can.`}
        />
      );
    }
    case "checking":
    case "starting":
      return (
        <LoadingNote
          title={gt`Loading voice models…`}
          detail={gt`The first call after an update can take up to a minute.`}
        />
      );
    case "downloadFailed":
      return (
        <Note action={gt`Retry`} onPress={retryVoiceEngine}>
          {gt`Voice download failed`}
        </Note>
      );
    case "failed":
      return (
        <Note action={gt`Retry`} onPress={retryVoiceEngine}>
          {gt`Voice stopped working`}
        </Note>
      );
    case "micDenied":
      return (
        <Note action={gt`Open Settings`} onPress={() => void Linking.openSettings()}>
          {gt`Microphone access is off`}
        </Note>
      );
    case "interrupted":
    case "suspended":
      return <Note>{gt`Paused while another app uses audio`}</Note>;
    case "listening":
      return null;
  }
}

function LoadingNote(props: { readonly title: string; readonly detail: string }) {
  return (
    <View className="flex-row items-start gap-2">
      <AppActivityIndicator size="small" colorClassName="accent-icon" />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-xs text-foreground">{props.title}</Text>
        <Note>{props.detail}</Note>
      </View>
    </View>
  );
}
