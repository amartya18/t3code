import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { memo, useEffect, useRef, useState } from "react";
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
  cancelAnimation,
  Easing,
  FadeIn,
  FadeOut,
  LayoutAnimationConfig,
  LinearTransition,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { voiceEngine } from "../../../modules/t3-voice-mode";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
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
import { FLOOR_SHAPES, floorCaption, floorPhase, type CallStatus } from "./callFloor";
import type { CallPhase } from "./callPhase";
import { followMicLevel, micEnergy } from "./micLevel";
import { useHomeWorking, useVoiceConnection, useVoiceThread } from "./useVoiceCall";
import {
  retryVoiceEngine,
  voiceEngineAtom,
  voicePhaseAtom,
  voiceSpeechAtom,
  voiceTranscriptSpeechAtom,
  type VoiceSpeechView,
} from "./useVoiceSpeech";
import {
  CircleButton,
  engineTitle,
  HangUpButton,
  MuteButton,
  SessionSettingsButton,
  SpeakerButton,
  useCallStatus,
  useCallStatusLabel,
  useThemeColor,
  VoiceClockTitle,
} from "./VoiceCallControls";
import { VOICE_ENGINE_SUPPORT } from "./voiceEngine";
import {
  sendVoiceMessage,
  VOICE_THREAD_TAG,
  voiceSessionAtom,
  type VoiceSession,
} from "./voiceSession";
import { useVoiceModeSettings } from "./voiceSettings";
import {
  voiceToolCalls,
  voiceTranscript,
  type SentTranscriptMessage,
  type TranscriptLine,
} from "./voiceTranscript";

export function VoiceCallScreen() {
  const session = useAtomValue(voiceSessionAtom);
  const navigation = useNavigation();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the router owns this screen; hanging up, or a restored route with no call, closes it
  useEffect(() => {
    if (session === null && navigation.isFocused() && navigation.canGoBack()) navigation.goBack();
  }, [session, navigation]);
  if (session === null) return null;
  return <VoiceCall session={session} />;
}

const SPEECH = VOICE_ENGINE_SUPPORT === "available";

function VoiceCall(props: { readonly session: VoiceSession }) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { thread } = props.session;
  const { status, phase } = useCallStatus(props.session);
  const statusLabel = useCallStatusLabel(status);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const quiet = SPEECH && !transcriptOpen;

  return (
    <KeyboardAvoidingView automaticOffset behavior="padding" className="flex-1 bg-screen">
      <View className="flex-1" style={{ paddingTop: insets.top + 8 }}>
        <View className="flex-row items-center justify-between gap-2 px-4">
          <CircleButton
            icon="chevron.down"
            label={gt("Minimize")}
            size={44}
            raised
            onPress={() => navigation.goBack()}
          />
          <View className="min-w-0 flex-1 items-center">
            <VoiceClockTitle
              session={props.session}
              status={SPEECH && transcriptOpen ? statusLabel : null}
              className="font-t3-bold text-lg"
            />
          </View>
          <SessionSettingsButton size={44} raised />
        </View>
        <HiddenThreadNotice environmentId={thread.environmentId} />
        {quiet ? (
          <CallFloor session={props.session} status={status} phase={phase} />
        ) : (
          <VoiceTranscript session={props.session} />
        )}
        {SPEECH ? null : <TypedMessageField session={props.session} />}
        {SPEECH ? (
          <PillButton
            icon="text.bubble"
            label={transcriptOpen ? gt("Hide transcript") : gt("Transcript")}
            expanded={transcriptOpen}
            onPress={() => setTranscriptOpen((open) => !open)}
          />
        ) : null}
        <CallControls
          muted={props.session.muted}
          speaker={props.session.speaker}
          paddingBottom={Math.max(insets.bottom, 16) + 8}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

function PillButton(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly icon?: AppSymbolName;
  readonly expanded?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={props.expanded === undefined ? undefined : { expanded: props.expanded }}
      onPress={props.onPress}
      className="min-h-[44px] flex-row items-center gap-2 self-center rounded-full border border-foreground/20 px-5 active:opacity-70 android:min-h-[48px]"
    >
      {props.icon === undefined ? null : (
        <SymbolView
          name={props.icon}
          size={16}
          tintColorClassName="accent-foreground"
          type="monochrome"
        />
      )}
      <Text className="font-t3-medium text-sm text-foreground">{props.label}</Text>
    </Pressable>
  );
}

function CallControls(props: {
  readonly muted: boolean;
  readonly speaker: boolean;
  readonly paddingBottom: number;
}) {
  return (
    <View
      className="flex-row items-center justify-between px-8 pt-3"
      style={{ paddingBottom: props.paddingBottom }}
    >
      <View className="flex-row items-center gap-4">
        {SPEECH ? <SpeakerButton on={props.speaker} size={52} /> : null}
        <MuteButton muted={props.muted} size={72} />
      </View>
      <HangUpButton size={72} />
    </View>
  );
}

const FLOOR_SIZE = 264;
const WORD_WIDTH = Math.round(FLOOR_SIZE * FLOOR_SHAPES.thinking.scale * 0.9);

function CallFloor(props: {
  readonly session: VoiceSession;
  readonly status: CallStatus | null;
  readonly phase: CallPhase | null;
}) {
  const livePhase = useAtomValue(voicePhaseAtom);
  const phase = floorPhase(props.status, props.phase);
  return (
    <View className="flex-1 items-center justify-center px-8">
      <View
        className="items-center justify-center"
        style={{ width: FLOOR_SIZE, height: FLOOR_SIZE }}
      >
        {phase === null ? null : <FloorCircle phase={phase} hearing={livePhase === "hearing"} />}
        {props.status === null ? null : <StatusWord status={props.status} />}
      </View>
      <View className="min-h-24 items-center gap-3 pt-2">
        {props.status === "offline" ? (
          <ReconnectingNote session={props.session} />
        ) : props.status === "engineNote" ? (
          <EngineAction />
        ) : (
          <FloorCaptionText session={props.session} phase={props.phase} />
        )}
        <HomeWorkingLine session={props.session} />
      </View>
    </View>
  );
}

const WORD_FADE_OUT_MS = 120;
const WORD_FADE_IN = FadeIn.duration(220).delay(WORD_FADE_OUT_MS);
const WORD_FADE_OUT = FadeOut.duration(WORD_FADE_OUT_MS);

function StatusWord(props: { readonly status: CallStatus }) {
  const engine = useAtomValue(voiceEngineAtom);
  const label = useCallStatusLabel(props.status);
  if (props.status === "engineNote") {
    return engine === null ? null : <FloorEngineNote engine={engine} />;
  }
  return (
    <View className="h-14" style={{ width: WORD_WIDTH }}>
      <LayoutAnimationConfig skipEntering>
        <Animated.View
          key={props.status}
          entering={WORD_FADE_IN}
          exiting={WORD_FADE_OUT}
          style={StyleSheet.absoluteFill}
          className="items-center justify-center"
        >
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.5}
            className={cn(
              "font-t3-bold text-[40px] leading-[48px]",
              props.status === "muted" ? "text-warning-foreground" : "text-foreground",
            )}
          >
            {label}
          </Text>
        </Animated.View>
      </LayoutAnimationConfig>
    </View>
  );
}

function ReconnectingNote(props: { readonly session: VoiceSession }) {
  const gt = useGT();
  const connection = useVoiceConnection(props.session.thread);
  return (
    <>
      {connection.queued.length > 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt("{count} waiting to send", { count: connection.queued.length })}
        </Text>
      ) : null}
      <PillButton label={gt("Retry")} onPress={connection.retry} />
    </>
  );
}

function EngineAction() {
  const gt = useGT();
  const engine = useAtomValue(voiceEngineAtom);
  const action = engine === null ? null : engineAction(gt, engine);
  return action === null ? null : <PillButton label={action.label} onPress={action.onPress} />;
}

function FloorEngineNote(props: { readonly engine: VoiceSpeechView["engine"] }) {
  const gt = useGT();
  const title = engineTitle(gt, props.engine);
  if (title === null) return null;
  return (
    <View className="w-full items-center gap-2 px-4">
      {engineLoading(props.engine) ? (
        <AppActivityIndicator size="small" colorClassName="accent-icon" />
      ) : null}
      <Text className="text-center font-t3-bold text-[26px] leading-[32px] text-foreground">
        {title}
      </Text>
      <EngineDetail engine={props.engine} className="text-center text-sm text-foreground-muted" />
    </View>
  );
}

const BREATH_HALF_MS = 1_500;
const BREATH_DEPTH = 0.03;
const MIC_SWELL = 0.15;

function FloorCircle(props: { readonly phase: CallPhase; readonly hearing: boolean }) {
  const shape = FLOOR_SHAPES[props.phase];
  const reducedMotion = useReducedMotion();
  const scale = useSharedValue(shape.scale);
  const opacity = useSharedValue(shape.opacity);
  const breath = useSharedValue(0.5);
  const level = useSharedValue(0);
  const energy = useSharedValue(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the phase drives UI-thread animations
  useEffect(() => {
    const ease = (to: number, duration: number) =>
      reducedMotion ? to : withTiming(to, { duration, easing: Easing.out(Easing.quad) });
    scale.set(ease(shape.scale, 280));
    opacity.set(ease(shape.opacity, props.phase === "ending" ? 700 : 280));
    cancelAnimation(breath);
    if (!shape.breathes || reducedMotion) {
      breath.set(0.5);
      return;
    }
    breath.set(
      withSequence(
        withTiming(0, { duration: BREATH_HALF_MS / 2, easing: Easing.inOut(Easing.sin) }),
        withRepeat(
          withTiming(1, { duration: BREATH_HALF_MS, easing: Easing.inOut(Easing.sin) }),
          -1,
          true,
        ),
      ),
    );
    return () => cancelAnimation(breath);
  }, [props.phase, shape, reducedMotion, scale, opacity, breath]);

  const followsMic = shape.followsMic && props.hearing;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native mic's level drives the circle while he talks
  useEffect(() => {
    if (!followsMic || voiceEngine === null) return;
    return followMicLevel(voiceEngine, level);
  }, [followsMic, level]);

  useAnimatedReaction(
    () => micEnergy(level.get()),
    (target, previous) => {
      if (target === previous) return;
      energy.set(reducedMotion ? target : withTiming(target, { duration: target > 0 ? 120 : 250 }));
    },
    [reducedMotion],
  );

  const style = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [
      {
        scale:
          scale.value *
          (1 + BREATH_DEPTH * (2 * breath.value - 1)) *
          (1 + MIC_SWELL * energy.value),
      },
    ],
  }));

  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, style]}
      className={cn(
        "rounded-full",
        shape.fill === "ring" && "border-2 border-foreground/20",
        shape.fill === "primary" && "bg-primary/25",
        shape.fill === "neutral" && "bg-foreground/12",
      )}
    />
  );
}

function FloorCaptionText(props: {
  readonly session: VoiceSession;
  readonly phase: CallPhase | null;
}) {
  const speech = useAtomValue(voiceTranscriptSpeechAtom);
  const state = useVoiceThread(props.session);
  const sent = sentMessages(Option.getOrNull(state.data));
  const caption =
    props.phase === null || speech === null
      ? null
      : floorCaption(props.phase, voiceTranscript(sent, [], [], speech), speech.shown);
  if (caption === null) return null;
  return (
    <Text numberOfLines={2} className="text-center text-sm text-foreground-muted">
      {caption.text}
      {caption.kind === "agent" && caption.unheard !== "" ? (
        <Text className="opacity-50">
          {caption.text === "" ? caption.unheard : ` ${caption.unheard}`}
        </Text>
      ) : null}
    </Text>
  );
}

function HomeWorkingLine(props: { readonly session: VoiceSession }) {
  const gt = useGT();
  if (!useHomeWorking(props.session)) return null;
  return (
    <View className="flex-row items-center gap-1.5">
      <SymbolView name="house" size={12} tintColorClassName="accent-icon-muted" type="monochrome" />
      <Text className="text-xs text-foreground-muted">{gt("Home is working")}</Text>
    </View>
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

function sentMessages(
  data: Option.Option.Value<ReturnType<typeof useVoiceThread>["data"]> | null,
): ReadonlyArray<SentTranscriptMessage> {
  return (
    data?.messages
      .filter((message) => message.notification === undefined)
      .map((message) => ({
        id: message.id,
        role: message.role,
        text: message.text,
        createdAtMs: DateTime.toEpochMillis(message.createdAt),
      })) ?? []
  );
}

/** Every line of the call, pinned to the newest; scrolling up to read stops the pinning. */
function VoiceTranscript(props: { readonly session: VoiceSession }) {
  const gt = useGT();
  const { thread } = props.session;
  const state = useVoiceThread(props.session);
  const connection = useVoiceConnection(thread);
  const speech = useAtomValue(voiceTranscriptSpeechAtom);
  const follow = useFollowNewest();
  const m = useMessages();
  const locale = useLocale();
  const [feedCache] = useState(createThreadFeedCache);
  const data = Option.getOrNull(state.data);
  const sent = sentMessages(data);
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

  return (
    <>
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
              />
            ),
          )}
        </LayoutAnimationConfig>
      </ScrollView>
      <View className="gap-1 px-6">
        <HomeWorkingLine session={props.session} />
        <SpeechNotes />
        {connection.offline ? (
          <Text className="text-xs text-foreground-muted">
            {gt("Reconnecting")}
            {connection.queued.length > 0
              ? ` · ${gt("{count} waiting to send", { count: connection.queued.length })}`
              : ""}
            {" · "}
            <Text
              accessibilityRole="button"
              className="text-xs text-primary-text"
              onPress={connection.retry}
            >
              {gt("Retry")}
            </Text>
          </Text>
        ) : null}
      </View>
    </>
  );
}

function SpeechNotes() {
  const gt = useGT();
  const speech = useAtomValue(voiceSpeechAtom);
  return (
    <>
      {speech === null ? null : <EngineNote engine={speech.engine} />}
      {VOICE_ENGINE_SUPPORT === "unsafeIos" ? (
        <Text className="text-xs text-foreground-muted">
          {gt("Voice is off on iOS 26.4 and later, where it crashes for now")}
        </Text>
      ) : null}
    </>
  );
}

/** Where the on-device voice stands, when it isn't simply listening. */
function EngineNote(props: { readonly engine: VoiceSpeechView["engine"] }) {
  const gt = useGT();
  const { engine } = props;
  const title = engineTitle(gt, engine);
  if (title === null) return null;
  if (engineLoading(engine)) {
    return (
      <View className="flex-row items-start gap-2">
        <AppActivityIndicator size="small" colorClassName="accent-icon" />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-xs text-foreground">{title}</Text>
          <EngineDetail engine={engine} className="text-xs text-foreground-muted" />
        </View>
      </View>
    );
  }
  const action = engineAction(gt, engine);
  return (
    <Text className="text-xs text-foreground-muted">
      {title}
      {action === null ? null : (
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
}

function engineLoading(engine: VoiceSpeechView["engine"]): boolean {
  return engine.kind === "downloading" || engine.kind === "checking" || engine.kind === "starting";
}

function engineAction(gt: ReturnType<typeof useGT>, engine: VoiceSpeechView["engine"]) {
  switch (engine.kind) {
    case "downloadFailed":
    case "failed":
      return { label: gt("Retry"), onPress: retryVoiceEngine };
    case "micDenied":
      return { label: gt("Open Settings"), onPress: () => void Linking.openSettings() };
    case "downloading":
    case "interrupted":
    case "checking":
    case "starting":
    case "listening":
      return null;
  }
}

function EngineDetail(props: {
  readonly engine: VoiceSpeechView["engine"];
  readonly className: string;
}) {
  const gt = useGT();
  switch (props.engine.kind) {
    case "downloading":
      return (
        <Text className={props.className}>{gt("About 700 MB, once. Use Wi-Fi if you can.")}</Text>
      );
    case "checking":
    case "starting":
      return <SlowLoadNote className={props.className} />;
    case "downloadFailed":
    case "micDenied":
    case "interrupted":
    case "failed":
    case "listening":
      return null;
  }
}

const SLOW_LOAD_NOTE_MS = 3_000;

function SlowLoadNote(props: { readonly className: string }) {
  const gt = useGT();
  const [slow, setSlow] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: the note shows only once loading runs long
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_LOAD_NOTE_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!slow) return null;
  return (
    <Text className={props.className}>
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
    return (
      <Text
        className={cn("text-base", props.newest ? "text-foreground" : "text-foreground-muted")}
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
