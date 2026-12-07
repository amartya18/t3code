import { useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { memo, useEffect, useRef, useState } from "react";
import {
  Linking,
  ScrollView,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Animated, {
  FadeIn,
  LayoutAnimationConfig,
  LinearTransition,
  useAnimatedStyle,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import {
  buildThreadFeed,
  createThreadFeedCache,
  type ThreadFeedActivity,
} from "../../lib/threadActivity";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ThreadWorkLogRow } from "../threads/thread-work-log";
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
import { voiceToolCalls, voiceTranscript, type TranscriptLine } from "./voiceTranscript";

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
          label={gt("Minimize")}
          size={44}
          tone="raised"
          onPress={() => navigation.goBack()}
        />
        <VoiceClockTitle session={session} className="font-t3-bold text-lg" />
        <SessionSettingsButton size={44} tone="raised" />
      </View>
      <VoiceTranscript session={session} />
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

const ROW_ENTERING = FadeIn.duration(180);
const ROW_LAYOUT = LinearTransition.duration(180);
const FOLLOW_SLACK = 24;

function useFollowNewest() {
  const ref = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const following = useRef(true);
  const laidOut = useRef(false);
  const release = () => {
    following.current = false;
  };
  const settle = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    following.current =
      contentSize.height - contentOffset.y - layoutMeasurement.height <= FOLLOW_SLACK;
  };
  return {
    ref,
    onScrollBeginDrag: release,
    onMomentumScrollBegin: release,
    onScrollEndDrag: settle,
    onMomentumScrollEnd: settle,
    onContentSizeChange: () => {
      if (!following.current) return;
      ref.current?.scrollToEnd({ animated: laidOut.current });
      laidOut.current = true;
    },
  };
}

function VoiceTranscript(props: { readonly session: VoiceSession }) {
  const { thread, call } = props.session;
  const data = useVoiceThread(props.session);
  const speech = useAtomValue(voiceSpeechAtom);
  const follow = useFollowNewest();
  const m = useMessages();
  const locale = useLocale();
  const [cache] = useState(createThreadFeedCache);
  const messages =
    data?.messages.flatMap(({ id, role, text, createdAt, notification }) =>
      notification === undefined
        ? { id, role, text, createdAtMs: DateTime.toEpochMillis(createdAt) }
        : [],
    ) ?? [];
  const tools =
    data === null
      ? []
      : voiceToolCalls(
          buildThreadFeed(data.visibleTurnItems, {
            attempts: data.attempts,
            nodes: data.nodes,
            cache,
            resolve: m,
            locale,
          }),
        );
  const opener = { id: "opener", kind: "agent" as const, text: call?.opener ?? "", unheard: "" };
  const lines = [
    ...(call === null ? [] : [opener]),
    ...voiceTranscript(messages, tools, speech?.engine.kind === "listening" ? speech : null),
  ];

  return (
    <>
      <ScrollView
        {...follow}
        className="flex-1"
        contentContainerClassName="grow justify-end gap-3 px-6 pb-3 pt-4"
        accessibilityLiveRegion="polite"
      >
        <LayoutAnimationConfig skipEntering>
          {lines.map((line, index) => (
            <Animated.View key={line.id} entering={ROW_ENTERING} layout={ROW_LAYOUT}>
              {line.kind === "tool" ? (
                <VoiceToolRow activity={line.activity} environmentId={thread.environmentId} />
              ) : (
                <TranscriptRow line={line} newest={index === lines.length - 1} />
              )}
            </Animated.View>
          ))}
        </LayoutAnimationConfig>
      </ScrollView>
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
    <Note action={gt("Retry")} onPress={() => void retry(props.thread.environmentId)}>
      {gt("Reconnecting")}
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
          title={gt("Downloading voice · {percent}%", { percent })}
          detail={gt("About 700 MB, once. Use Wi-Fi if you can.")}
        />
      );
    }
    case "checking":
    case "starting":
      return (
        <LoadingNote
          title={gt("Loading voice models…")}
          detail={gt("The first call after an update can take up to a minute.")}
        />
      );
    case "downloadFailed":
      return (
        <Note action={gt("Retry")} onPress={retryVoiceEngine}>
          {gt("Voice download failed")}
        </Note>
      );
    case "failed":
      return (
        <Note action={gt("Retry")} onPress={retryVoiceEngine}>
          {gt("Voice stopped working")}
        </Note>
      );
    case "micDenied":
      return (
        <Note action={gt("Open Settings")} onPress={() => void Linking.openSettings()}>
          {gt("Microphone access is off")}
        </Note>
      );
    case "interrupted":
    case "suspended":
      return <Note>{gt("Paused while another app uses audio")}</Note>;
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

const VoiceToolRow = memo(function VoiceToolRow(props: {
  readonly activity: ThreadFeedActivity;
  readonly environmentId: EnvironmentId;
}) {
  const [expanded, setExpanded] = useState(false);
  const iconSubtleColor = useThemeColor("text-icon-subtle");
  const { themeAppearance } = useAppearancePreferences();
  return (
    <ThreadWorkLogRow
      row={props.activity}
      anchorKey={props.activity.id}
      copied={false}
      expanded={expanded}
      environmentId={props.environmentId}
      iconSubtleColor={iconSubtleColor}
      themeAppearance={themeAppearance}
      onCopyRow={(_rowId, value) =>
        copyTextWithHaptic(value, { target: "voice-tool-row", feedback: "selection" })
      }
      onToggleRow={() => setExpanded((open) => !open)}
      renderImage={() => null}
      renderReasoning={(text) => <Text className="text-sm text-foreground-muted">{text}</Text>}
      onPressPreview={() => {}}
    />
  );
});

function TranscriptRow(props: {
  readonly line: Exclude<TranscriptLine, { kind: "tool" }>;
  readonly newest: boolean;
}) {
  const gt = useGT();
  const { line, newest } = props;
  switch (line.kind) {
    case "peerReply":
    case "peerNote":
      return (
        <View className="flex-row items-center gap-1.5">
          <SymbolView
            name={line.name === "Home" ? "house" : "bubble.left"}
            size={12}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
          <Text numberOfLines={2} className="shrink text-xs text-foreground-muted">
            {line.kind === "peerReply" ? gt("{name} replied", { name: line.name }) : line.text}
          </Text>
        </View>
      );
    case "agent":
      return (
        <Text
          className={cn("text-base", newest ? "text-foreground" : "text-foreground-muted")}
          style={{ maxWidth: "88%" }}
        >
          {line.text}
          <Text className="text-foreground-muted opacity-50">
            {line.text === "" ? line.unheard : ` ${line.unheard}`}
          </Text>
        </Text>
      );
    case "user":
      return (
        <Text
          className={cn(
            "self-end text-right text-base text-foreground-muted",
            !newest && "opacity-70",
          )}
          style={{ maxWidth: "80%" }}
        >
          {line.text}
        </Text>
      );
  }
}
