import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { useGT, useLocale, useMessages } from "gt-react-native";
import {
  memo,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  Linking,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import Animated, {
  FadeIn,
  LayoutAnimationConfig,
  LinearTransition,
  SlideInDown,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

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
import { CallOrb, PillOrb } from "./CallOrb";
import { callCaption, captionChars } from "./orbPose";
import type { CallPhase } from "./callPhase";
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
        {VOICE_ENGINE_SUPPORT === "available" ? (
          <OrbStage session={props.session} ended={props.ended} />
        ) : (
          <>
            <VoiceTranscript session={props.session} />
            <CallNotes thread={thread} />
            <TypedMessageField session={props.session} />
          </>
        )}
        <CallControls
          muted={props.session.muted}
          speaker={props.session.speaker}
          paddingBottom={Math.max(insets.bottom, 16) + 8}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

const SPEAKER = VOICE_ENGINE_SUPPORT === "available";

function CallControls(props: {
  readonly muted: boolean;
  readonly speaker: boolean;
  readonly paddingBottom: number;
}) {
  return (
    <View
      className="flex-row items-center justify-center gap-6 px-7 pt-5"
      style={{ paddingBottom: props.paddingBottom }}
    >
      {SPEAKER ? <SpeakerButton on={props.speaker} size={58} /> : null}
      <MuteButton muted={props.muted} size={58} />
      <HangUpButton size={58} />
    </View>
  );
}

const ORB_SHARE = 0.55;
const ORB_MAX = 300;
const CAPTION_INSET = 24;
const CAPTION_FONT = 21;

function OrbStage(props: { readonly session: VoiceSession; readonly ended: boolean }) {
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const livePhase = useAtomValue(voicePhaseAtom) ?? "starting";
  const phase = props.ended ? "ending" : livePhase;
  if (transcriptOpen) {
    return (
      <>
        <Animated.View
          entering={SlideInDown.duration(220)}
          className="mx-2 mt-1.5 flex-1 rounded-t-3xl border-t border-border-subtle bg-card"
        >
          <TranscriptHandle open phase={phase} onOpenChange={setTranscriptOpen} />
          <VoiceTranscript session={props.session} />
        </Animated.View>
        <CallNotes thread={props.session.thread} />
      </>
    );
  }
  return (
    <View className="flex-1">
      <View
        className="flex-1 items-center justify-center gap-4"
        style={{ paddingHorizontal: CAPTION_INSET }}
      >
        <LiveOrb session={props.session} phase={phase} />
        <View className="min-h-[56px] w-full justify-start">
          <CallNotes thread={props.session.thread}>
            <Caption session={props.session} phase={phase} />
          </CallNotes>
        </View>
      </View>
      <TranscriptHandle open={false} phase={phase} onOpenChange={setTranscriptOpen} />
    </View>
  );
}

function LiveOrb(props: { readonly session: VoiceSession; readonly phase: CallPhase }) {
  const { width } = useWindowDimensions();
  const connection = useVoiceConnection(props.session.thread);
  const homeWorking = useHomeWorking(props.session);
  return (
    <CallOrb
      size={Math.min(ORB_MAX, Math.round(width * ORB_SHARE))}
      phase={props.phase}
      muted={props.session.muted}
      offline={connection.offline}
      homeWorking={homeWorking}
    />
  );
}

function Caption(props: { readonly session: VoiceSession; readonly phase: CallPhase }) {
  const { width } = useWindowDimensions();
  const caption = callCaption(
    useCallLines(props.session, false),
    props.phase,
    captionChars(width - 2 * CAPTION_INSET, CAPTION_FONT),
  );
  if (caption === null) return null;
  return (
    <Text
      numberOfLines={2}
      className={cn(
        "text-center text-xl leading-7",
        caption.live ? "text-foreground" : "text-foreground-muted",
      )}
    >
      {caption.text}
      {caption.unheard === "" ? null : (
        <Text className="text-foreground-muted opacity-50">{` ${caption.unheard}`}</Text>
      )}
    </Text>
  );
}

function TranscriptHandle(props: {
  readonly open: boolean;
  readonly phase: CallPhase;
  readonly onOpenChange: Dispatch<SetStateAction<boolean>>;
}) {
  const gt = useGT();
  const { onOpenChange } = props;
  const [gesture] = useState(() =>
    Gesture.Exclusive(
      Gesture.Pan()
        .activeOffsetY([-12, 12])
        .runOnJS(true)
        .onEnd((event) => onOpenChange(event.translationY < 0)),
      Gesture.Tap()
        .runOnJS(true)
        .onEnd(() => onOpenChange((open) => !open)),
    ),
  );
  return (
    <GestureDetector gesture={gesture}>
      <View
        collapsable={false}
        accessible
        accessibilityRole="button"
        accessibilityLabel={gt("Transcript", { $context: "noun, the voice call's written record" })}
        accessibilityState={{ expanded: props.open }}
        accessibilityActions={[{ name: "activate" }]}
        onAccessibilityAction={() => onOpenChange((open) => !open)}
        className="min-h-11 items-center justify-center gap-1 self-stretch py-1.5"
      >
        <View className="h-1 w-9 rounded-full bg-border" />
        <View className="flex-row items-center gap-1.5">
          {props.open ? <PillOrb phase={props.phase} /> : null}
          <Text className="text-xs font-t3-medium text-foreground-muted">
            {gt("Transcript", { $context: "noun, the voice call's written record" })}
          </Text>
          <SymbolView
            name={props.open ? "chevron.down" : "chevron.up"}
            size={11}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
          />
        </View>
      </View>
    </GestureDetector>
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

function useCallLines(session: VoiceSession, withTools: boolean): ReadonlyArray<TranscriptLine> {
  const state = useVoiceThread(session);
  const connection = useVoiceConnection(session.thread);
  const speech = useAtomValue(voiceTranscriptSpeechAtom);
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
    data === null || !withTools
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
  return voiceTranscript(
    sent,
    tools,
    connection.queued.map((message) => ({
      id: message.messageId,
      role: "user" as const,
      text: message.text,
    })),
    speech,
  );
}

/** Every line of the call, pinned to the newest; scrolling up to read stops the pinning. */
function VoiceTranscript(props: { readonly session: VoiceSession }) {
  const gt = useGT();
  const { environmentId } = props.session.thread;
  const lines = useCallLines(props.session, true);
  const follow = useFollowNewest();
  if (lines.length === 0) {
    return (
      <View className="flex-1 items-center justify-center px-6">
        <Text className="text-center text-sm text-foreground-muted">
          {gt("Nothing said yet", { $context: "empty voice call transcript" })}
        </Text>
      </View>
    );
  }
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
            <VoiceToolRow key={line.id} activity={line.activity} environmentId={environmentId} />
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
  );
}

function CallNotes(props: {
  readonly thread: VoiceSession["thread"];
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const connection = useVoiceConnection(props.thread);
  const speech = useAtomValue(voiceSpeechAtom);
  const engine = speech === null || speech.engine.kind === "listening" ? null : speech.engine;
  const unsafeIos = VOICE_ENGINE_SUPPORT === "unsafeIos";
  if (engine === null && !unsafeIos && !connection.offline) return props.children ?? null;
  return (
    <View className="items-center gap-1 px-6">
      {engine === null ? null : <EngineNote engine={engine} />}
      {unsafeIos ? (
        <NoteLine text={gt("Voice is off on iOS 26.4 and later, where it crashes for now")} />
      ) : null}
      {connection.offline ? (
        <NoteLine
          text={
            connection.queued.length > 0
              ? `${gt("Reconnecting")} · ${gt("{count} waiting to send", { count: connection.queued.length })}`
              : gt("Reconnecting")
          }
          action={{ label: gt("Retry"), onPress: connection.retry }}
          strong
        />
      ) : null}
    </View>
  );
}

function NoteLine(props: {
  readonly text: string;
  readonly action?: { readonly label: string; readonly onPress: () => void };
  readonly strong?: boolean;
}) {
  return (
    <View className="flex-row items-center justify-center">
      <Text
        className={cn(
          "shrink text-center text-base",
          props.strong === true ? "text-foreground" : "text-foreground-muted",
        )}
      >
        {props.action === undefined ? props.text : `${props.text} ·`}
      </Text>
      {props.action === undefined ? null : (
        <Pressable
          accessibilityRole="button"
          onPress={props.action.onPress}
          className="min-h-11 justify-center px-1.5 active:opacity-70"
        >
          <Text className="text-base font-t3-medium text-primary-text">{props.action.label}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** Where the on-device voice stands, when it isn't simply listening. */
function EngineNote(props: { readonly engine: VoiceSpeechView["engine"] }) {
  const gt = useGT();
  const { engine } = props;
  switch (engine.kind) {
    case "downloading":
      return (
        <LoadingNote
          title={gt("Downloading voice · {percent}%", {
            percent: Math.floor(engine.fraction * 100),
          })}
        >
          <NoteLine text={gt("About 700 MB, once. Use Wi-Fi if you can.")} />
        </LoadingNote>
      );
    case "downloadFailed":
      return (
        <NoteLine
          text={gt("Voice download failed")}
          action={{ label: gt("Retry"), onPress: retryVoiceEngine }}
        />
      );
    case "micDenied":
      return (
        <NoteLine
          text={gt("Microphone access is off")}
          action={{ label: gt("Open Settings"), onPress: () => void Linking.openSettings() }}
        />
      );
    case "interrupted":
      return <NoteLine text={gt("Paused while another app uses audio")} />;
    case "failed":
      return (
        <NoteLine
          text={gt("Voice stopped working")}
          action={{ label: gt("Retry"), onPress: retryVoiceEngine }}
        />
      );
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
    <View className="items-center">
      <View className="min-h-11 flex-row items-center justify-center gap-2">
        <AppActivityIndicator size="small" colorClassName="accent-icon" />
        <Text className="shrink text-center text-base text-foreground">{props.title}</Text>
      </View>
      {props.children}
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
  return <NoteLine text={gt("The first call after an update can take up to a minute.")} />;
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
