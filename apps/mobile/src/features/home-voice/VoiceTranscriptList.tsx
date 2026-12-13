import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  buildThreadFeed,
  createThreadFeedCache,
  type ThreadFeedActivity,
} from "@t3tools/client-runtime/work-log/thread-feed";
import type { EnvironmentId, OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import { markdownProseDirection } from "@t3tools/shared/textDirection";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import * as DateTime from "effect/DateTime";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { memo, useRef, useState } from "react";
import { ScrollView, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import Animated, { FadeIn, LayoutAnimationConfig, LinearTransition } from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { appAtomRegistry } from "../../state/atom-registry";
import { resolveThreadLink, useLiveThreadLinkLabels } from "../../state/entities";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ThreadWorkLogRow } from "../threads/thread-work-log";
import { useOpenThreadLink } from "../threads/useOpenThreadLink";
import { useThemeColor } from "./VoiceCallControls";
import { voiceToolCalls, type CallLine, type TranscriptMessage } from "./voiceTranscript";

export function useCallLog(data: OrchestrationV2ThreadProjection | null) {
  const m = useMessages();
  const locale = useLocale();
  const [cache] = useState(createThreadFeedCache);
  const messages: ReadonlyArray<TranscriptMessage> =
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
  return { messages, tools };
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

export function VoiceTranscriptList(props: {
  readonly lines: ReadonlyArray<CallLine>;
  readonly environmentId: EnvironmentId;
  readonly underAppBar?: boolean;
}) {
  const { lines, environmentId } = props;
  const follow = useFollowNewest();
  return (
    <ScrollView
      {...follow}
      className="flex-1"
      contentInsetAdjustmentBehavior={props.underAppBar ? "automatic" : "never"}
      contentContainerClassName="grow justify-end gap-3 px-6 pb-3 pt-4"
      accessibilityLiveRegion="polite"
    >
      <LayoutAnimationConfig skipEntering>
        {lines.map((line, index) => (
          <Animated.View key={line.id} entering={ROW_ENTERING} layout={ROW_LAYOUT}>
            {line.kind === "tool" ? (
              <VoiceToolRow activity={line.activity} environmentId={environmentId} />
            ) : line.kind === "home" ? (
              <HomeAnswerRow name={line.name} text={line.text} environmentId={environmentId} />
            ) : (
              <TranscriptRow line={line} newest={index === lines.length - 1} />
            )}
          </Animated.View>
        ))}
      </LayoutAnimationConfig>
    </ScrollView>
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
      onCopyRow={({ row }) =>
        copyTextWithHaptic(row.getCopyText(), { target: "voice-tool-row", feedback: "selection" })
      }
      onToggleRow={() => setExpanded((open) => !open)}
      renderImage={() => null}
      renderReasoning={(text) => <Text className="text-sm text-foreground-muted">{text}</Text>}
      onPressPreview={() => {}}
    />
  );
});

function HomeAnswerRow(props: {
  readonly name: string;
  readonly text: string;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const styles = useMarkdownPreviewStyles();
  const markdown = useLiveThreadLinkLabels(props.text, props.environmentId);
  const openThreadLink = useOpenThreadLink(props.environmentId);
  const openPullRequest = useOpenPullRequest();
  const openLink = (href: string) => {
    const link = parseThreadLinkHref(href);
    if (link === null) {
      void openPullRequest(href);
      return;
    }
    openThreadLink(
      resolveThreadLink((atom) => appAtomRegistry.get(atom), link, props.environmentId) ??
        scopeThreadRef(props.environmentId, link.threadId),
    );
  };
  return (
    <View className="gap-1.5 rounded-2xl bg-subtle px-3.5 py-2.5">
      <View className="flex-row items-center gap-1.5">
        <SymbolView
          name={props.name === "Home" ? "house" : "bubble.left"}
          size={12}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
        <Text className="font-t3-medium text-xs text-foreground-muted">
          {props.name === "Home" ? gt`Home` : props.name}
        </Text>
      </View>
      <SelectableMarkdownText
        markdown={markdown}
        textStyle={styles.nativeTextStyle}
        writingDirection={markdownProseDirection(markdown)}
        onLinkPress={openLink}
      />
    </View>
  );
}

function TranscriptRow(props: {
  readonly line: Exclude<CallLine, { kind: "tool" | "home" }>;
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
            {line.kind === "peerReply" ? gt`${{ name: line.name }} replied` : line.text}
          </Text>
        </View>
      );
    case "agent": {
      const said = (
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
      if (line.text !== "") return said;
      const notPlayed = gt({ context: "a voice reply that was never spoken aloud" })`Not played`;
      return (
        <View className="gap-1">
          <View className="flex-row items-center gap-1.5">
            <SymbolView
              name="speaker.slash"
              size={12}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
            <Text className="text-xs text-foreground-muted">{notPlayed}</Text>
          </View>
          {said}
        </View>
      );
    }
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
