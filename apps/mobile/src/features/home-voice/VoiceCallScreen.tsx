import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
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
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import {
  buildThreadFeed,
  createThreadFeedCache,
  type ThreadFeedActivity,
} from "../../lib/threadActivity";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ThreadWorkLogRow } from "../threads/thread-work-log";
import { serverEnvironment } from "../../state/server";
import { callStatus } from "./callStatus";
import { CallStatusLine, useSteadyStatus } from "./CallStatusLine";
import { callGlow, callWaveHeights } from "./callWave";
import { useHomeWorking, useVoiceConnection, useVoiceThread } from "./useVoiceCall";
import {
  retryVoiceEngine,
  voicePhaseAtom,
  voiceSpeechAtom,
  voiceTranscriptSpeechAtom,
  type VoiceSpeechView,
} from "./useVoiceSpeech";
import {
  CircleButton,
  HangUpButton,
  MuteButton,
  SessionSettingsButton,
  SpeakerButton,
  useSendSweep,
  useThemeColor,
  useVoiceWave,
  VoiceClockTitle,
  VoiceWaveform,
  type VoiceWave,
} from "./VoiceCallControls";
import { VOICE_ENGINE_SUPPORT } from "./voiceEngine";
import {
  sendVoiceMessage,
  VOICE_THREAD_TAG,
  voiceSessionAtom,
  type VoiceSession,
} from "./voiceSession";
import { useVoiceModeSettings } from "./voiceSettings";
import { voiceToolCalls, voiceTranscript, type TranscriptLine } from "./voiceTranscript";

export function VoiceCallScreen() {
  const session = useAtomValue(voiceSessionAtom);
  const navigation = useNavigation();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the router owns this screen; hanging up, or a restored route with no call, closes it
  useEffect(() => {
    if (session === null && navigation.isFocused() && navigation.canGoBack()) navigation.goBack();
  }, [session, navigation]);
  // The sheet slides away after the call ends, so it keeps drawing the last call until it's gone.
  const [last, setLast] = useState(session);
  if (session !== null && session !== last) setLast(session);
  const shown = session ?? last;
  if (shown === null) return null;
  return <VoiceCall session={shown} ended={session === null} />;
}

function VoiceCall(props: { readonly session: VoiceSession; readonly ended: boolean }) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { thread } = props.session;

  return (
    <KeyboardAvoidingView automaticOffset behavior="padding" className="flex-1 bg-screen">
      <View className="flex-1" style={{ paddingTop: insets.top + 8 }}>
        <View className="flex-row items-center justify-between px-4">
          <CircleButton
            icon="chevron.down"
            label={gt("Minimize")}
            size={44}
            raised
            onPress={() => navigation.goBack()}
          />
          <VoiceClockTitle session={props.session} className="font-t3-bold text-lg" />
          <SessionSettingsButton size={44} raised />
        </View>
        <HiddenThreadNotice environmentId={thread.environmentId} />
        <VoiceTranscript session={props.session} />
        <CallStatusSlot session={props.session} ended={props.ended} />
        {VOICE_ENGINE_SUPPORT === "available" ? null : (
          <TypedMessageField session={props.session} />
        )}
        <CallControls
          session={props.session}
          muted={props.session.muted}
          speaker={props.session.speaker}
          paddingBottom={Math.max(insets.bottom, 16) + 8}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

const SPEAKER = VOICE_ENGINE_SUPPORT === "available";
// Fewer bars leave room for the speaker button on a 375 pt wide phone.
const CALL_WAVE = callWaveHeights(SPEAKER ? 19 : 29, 30);

function CallControls(props: {
  readonly session: VoiceSession;
  readonly muted: boolean;
  readonly speaker: boolean;
  readonly paddingBottom: number;
}) {
  const { offline } = useVoiceConnection(props.session.thread);
  const wave = useVoiceWave("call", useAtomValue(voicePhaseAtom), offline);
  useSendSweep(wave);
  return (
    <View className="pt-5" style={{ paddingBottom: props.paddingBottom }}>
      <CallGlow wave={wave} />
      <View className="flex-row items-center justify-between px-7">
        <View className="flex-row gap-3">
          {SPEAKER ? <SpeakerButton on={props.speaker} size={58} /> : null}
          <MuteButton muted={props.muted} size={58} />
        </View>
        <VoiceWaveform heights={CALL_WAVE} wave={wave} dot={3} />
        <HangUpButton size={58} />
      </View>
    </View>
  );
}

/** A gradient drawn once; only its opacity and scale move, on the UI thread. */
function CallGlow(props: { readonly wave: VoiceWave }) {
  const blue = useThemeColor("text-primary");
  const { energy, sweep } = props.wave;
  const style = useAnimatedStyle(() => {
    const glow = callGlow({ energy: energy.value, sweep: sweep.value });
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

function HiddenThreadNotice(props: {
  readonly environmentId: VoiceSession["thread"]["environmentId"];
}) {
  const gt = useGT();
  const hiddenTags = useAtomValue(serverEnvironment.hiddenThreadTagsAtom(props.environmentId));
  if (hiddenTags?.includes(VOICE_THREAD_TAG) === true) return null;
  const notice = gt(
    "This voice thread shows in your thread lists. Turn on hiding for the voice tag in this server's settings to keep it out.",
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={notice}
      className="mt-2 flex-row items-center justify-center gap-1.5 self-center px-3 py-1 active:opacity-70"
      onPress={() => Dialog.alert(gt("Voice thread not hidden"), notice)}
    >
      <SymbolView
        name="exclamationmark.triangle"
        size={13}
        tintColorClassName="accent-warning-foreground"
        type="monochrome"
      />
      <Text className="text-xs text-warning-foreground">{gt("Voice thread not hidden")}</Text>
    </Pressable>
  );
}

const ROW_ENTERING = FadeIn.duration(180);
const ROW_LAYOUT = LinearTransition.duration(180);
/** How close to the end still counts as reading the newest line, so new lines scroll into view. */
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

/** Every line of the call, pinned to the newest; scrolling up to read stops the pinning. */
function VoiceTranscript(props: { readonly session: VoiceSession }) {
  const { thread } = props.session;
  const state = useVoiceThread(props.session);
  const connection = useVoiceConnection(thread);
  const speech = useAtomValue(voiceTranscriptSpeechAtom);
  const follow = useFollowNewest();
  const m = useMessages();
  const locale = useLocale();
  const [feedCache] = useState(createThreadFeedCache);
  const data = Option.getOrNull(state.data);
  const sent =
    data?.messages
      .filter((message) => message.notification === undefined)
      .map((message) => ({
        id: message.id,
        role: message.role,
        text: message.text,
        createdAtMs: DateTime.toEpochMillis(message.createdAt),
      })) ?? [];
  const tools =
    data === null
      ? []
      : voiceToolCalls(
          buildThreadFeed(data.visibleTurnItems, {
            attempts: data.attempts,
            nodes: data.nodes,
            cache: feedCache,
            resolve: m,
            locale,
          }),
        );
  const lines = voiceTranscript(
    sent,
    tools,
    connection.queued.map((message) => ({
      id: message.messageId,
      role: "user" as const,
      text: message.text,
    })),
    speech,
  );
  const lastAgent = lines.findLastIndex((line) => line.kind === "agent");

  return (
    <ScrollView
      {...follow}
      className="flex-1"
      contentContainerClassName="grow justify-end gap-3 px-6 pb-3 pt-4"
      accessibilityLiveRegion="polite"
    >
      <LayoutAnimationConfig skipEntering>
        {lines.map((line, index) =>
          line.kind === "tool" ? (
            <VoiceToolRow
              key={line.id}
              activity={line.activity}
              environmentId={thread.environmentId}
            />
          ) : (
            <TranscriptRow
              key={line.id}
              kind={line.kind}
              text={line.kind === "homeReply" ? "" : line.text}
              unheard={line.kind === "agent" ? line.unheard : ""}
              newest={index === lines.length - 1}
              lastAgent={index === lastAgent}
            />
          ),
        )}
      </LayoutAnimationConfig>
    </ScrollView>
  );
}

function CallStatusSlot(props: { readonly session: VoiceSession; readonly ended: boolean }) {
  const gt = useGT();
  const connection = useVoiceConnection(props.session.thread);
  const phase = useAtomValue(voicePhaseAtom);
  const homeWorking = useHomeWorking(props.session);
  const status = useSteadyStatus(
    callStatus(props.ended ? "ending" : phase, props.session.muted, connection.offline),
  );
  if (VOICE_ENGINE_SUPPORT === "unsafeIos") {
    return (
      <Text className="px-6 text-xs text-foreground-muted">
        {gt("Voice is off on iOS 26.4 and later, where it crashes for now")}
      </Text>
    );
  }
  const line =
    status === null ? null : (
      <CallStatusLine
        status={status}
        homeWorking={homeWorking}
        queued={connection.queued.length}
        onRetry={connection.retry}
      />
    );
  return (
    <View className="pt-2">{phase === "starting" ? <SpeechNote>{line}</SpeechNote> : line}</View>
  );
}

/** While the call starts, the engine's note takes the status line's place; it has its own actions. */
function SpeechNote(props: { readonly children: ReactNode }) {
  const speech = useAtomValue(voiceSpeechAtom);
  if (speech === null || speech.engine.kind === "listening") return props.children;
  return (
    <View className="px-6">
      <EngineNote engine={speech.engine} />
    </View>
  );
}

/** Where the on-device voice stands, when it isn't simply listening. */
function EngineNote(props: { readonly engine: VoiceSpeechView["engine"] }) {
  const gt = useGT();
  const { engine } = props;
  const note = (
    text: string,
    action?: { readonly label: string; readonly onPress: () => void },
  ) => (
    <Text className="text-xs text-foreground-muted">
      {text}
      {action === undefined ? null : (
        <>
          {" · "}
          <Text
            accessibilityRole="button"
            className="text-xs text-primary-text"
            onPress={action.onPress}
          >
            {action.label}
          </Text>
        </>
      )}
    </Text>
  );
  switch (engine.kind) {
    case "downloading":
      return (
        <LoadingNote
          title={gt("Downloading voice · {percent}%", {
            percent: Math.floor(engine.fraction * 100),
          })}
        >
          {note(gt("About 700 MB, once. Use Wi-Fi if you can."))}
        </LoadingNote>
      );
    case "downloadFailed":
      return note(gt("Voice download failed"), { label: gt("Retry"), onPress: retryVoiceEngine });
    case "micDenied":
      return note(gt("Microphone access is off"), {
        label: gt("Open Settings"),
        onPress: () => void Linking.openSettings(),
      });
    case "interrupted":
      return note(gt("Paused while another app uses audio"));
    case "failed":
      return note(gt("Voice stopped working"), { label: gt("Retry"), onPress: retryVoiceEngine });
    case "checking":
    case "starting":
      return (
        <LoadingNote title={gt("Loading voice models…")}>
          <SlowLoadNote />
        </LoadingNote>
      );
    case "listening":
      return null;
  }
}

function LoadingNote(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <View className="flex-row items-start gap-2">
      <AppActivityIndicator size="small" colorClassName="accent-icon" />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-xs text-foreground">{props.title}</Text>
        {props.children}
      </View>
    </View>
  );
}

const SLOW_LOAD_NOTE_MS = 3_000;

function SlowLoadNote() {
  const gt = useGT();
  const [slow, setSlow] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: the note shows only once loading runs long
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_LOAD_NOTE_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!slow) return null;
  return (
    <Text className="text-xs text-foreground-muted">
      {gt("The first call after an update can take up to a minute.")}
    </Text>
  );
}

/** A tool call of the voice agent, drawn as the thread's work log draws it. */
const VoiceToolRow = memo(function VoiceToolRow(props: {
  readonly activity: ThreadFeedActivity;
  readonly environmentId: EnvironmentId;
}) {
  const [expanded, setExpanded] = useState(false);
  const iconSubtleColor = useThemeColor("text-icon-subtle");
  const { themeAppearance } = useAppearancePreferences();
  return (
    <Animated.View entering={ROW_ENTERING} layout={ROW_LAYOUT}>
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
    </Animated.View>
  );
});

/** One line of the call; memoized so a streamed reply redraws only its own row. */
const TranscriptRow = memo(function TranscriptRow(props: {
  readonly kind: TranscriptLine["kind"];
  readonly text: string;
  readonly unheard: string;
  readonly newest: boolean;
  readonly lastAgent: boolean;
}) {
  return (
    <Animated.View entering={ROW_ENTERING} layout={ROW_LAYOUT}>
      <TranscriptLineText {...props} />
    </Animated.View>
  );
});

function TranscriptLineText(props: {
  readonly kind: TranscriptLine["kind"];
  readonly text: string;
  readonly unheard: string;
  readonly newest: boolean;
  readonly lastAgent: boolean;
}) {
  const gt = useGT();
  if (props.kind === "homeReply" || props.kind === "homeNote") {
    return (
      <View className="flex-row items-center gap-1.5">
        <SymbolView
          name="house"
          size={12}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
        <Text numberOfLines={2} className="shrink text-xs text-foreground-muted">
          {props.kind === "homeReply" ? gt("Home replied") : props.text}
        </Text>
      </View>
    );
  }
  if (props.kind === "agent") {
    return props.lastAgent ? (
      <SpokenAgentLine {...props} />
    ) : (
      <AgentLineText {...props} spoken={false} />
    );
  }
  return (
    <Text
      className={cn(
        "text-base self-end text-right text-foreground-muted",
        !props.newest && "opacity-70",
      )}
      style={{ maxWidth: "80%" }}
    >
      {props.text}
    </Text>
  );
}

function SpokenAgentLine(props: {
  readonly text: string;
  readonly unheard: string;
  readonly newest: boolean;
}) {
  const phase = useAtomValue(voicePhaseAtom);
  const spoken = phase === "speaking" || phase === "ending";
  return (
    <View>
      <View
        className={cn(
          "absolute inset-y-0 -left-3 w-0.5 rounded-full",
          spoken ? "bg-foreground" : phase === "ducked" ? "bg-foreground-muted" : "bg-transparent",
        )}
      />
      <AgentLineText {...props} spoken={spoken} />
    </View>
  );
}

function AgentLineText(props: {
  readonly text: string;
  readonly unheard: string;
  readonly newest: boolean;
  readonly spoken: boolean;
}) {
  return (
    <Text
      className={cn(
        "text-base",
        props.newest || props.spoken ? "text-foreground" : "text-foreground-muted",
      )}
      style={{ maxWidth: "88%" }}
    >
      {props.text}
      {props.unheard === "" ? null : (
        <Text className="text-foreground-muted opacity-50">
          {props.text === "" ? props.unheard : ` ${props.unheard}`}
        </Text>
      )}
    </Text>
  );
}

/** Until this build has speech, Amar types what he would say. */
function TypedMessageField(props: { readonly session: VoiceSession }) {
  const gt = useGT();
  const settings = useVoiceModeSettings();
  const [text, setText] = useState("");
  const send = () => {
    const message = text.trim();
    if (message === "" || settings === null) return;
    setText("");
    void sendVoiceMessage(props.session.thread, settings, message).catch(() => {
      setText(message);
    });
  };
  return (
    <View className="flex-row items-center gap-2 px-4 pt-4">
      <TextInput
        accessibilityLabel={gt("Message the voice agent")}
        className="min-h-11 flex-1 rounded-full py-2.5"
        placeholder={gt("Type until speech arrives")}
        value={text}
        onChangeText={setText}
        returnKeyType="send"
        submitBehavior="submit"
        onSubmitEditing={send}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("Send")}
        accessibilityState={{ disabled: text.trim() === "" }}
        disabled={text.trim() === ""}
        onPress={send}
        className={cn(
          "size-11 items-center justify-center rounded-full active:opacity-70",
          text.trim() === "" ? "bg-subtle-strong" : "bg-primary",
        )}
      >
        <SymbolView
          name="arrow.up"
          size={18}
          tintColorClassName={
            text.trim() === "" ? "accent-icon-subtle" : "accent-primary-foreground"
          }
          type="monochrome"
        />
      </Pressable>
    </View>
  );
}
