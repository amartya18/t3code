import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { homeKey } from "@t3tools/client-runtime/state/home";
import type { HomeChild, HomeChildren } from "@t3tools/client-runtime/state/home-children";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { part, plural, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Keyboard, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { SymbolView, type AppSymbolViewProps } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { relativeTime } from "../../lib/time";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { homeChildrenAtom } from "../../state/home";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { DONE_STATUS_LABEL, STATUS_LABEL_BY_STATUS } from "../threads/thread-list-v2-items";
import { useVisibleSecondClock } from "../threads/use-visible-second-clock";
import { useHomeTexting } from "./homeTexting.fork";

type Tab = "threads" | "prs";

const RECENT_SHOWN = 5;

function Pill(props: {
  readonly icon?: AppSymbolViewProps["name"];
  readonly iconTintClassName?: string;
  readonly label: string;
  readonly count?: number;
  readonly tone?: "warning";
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        props.count === undefined ? props.label : `${props.label}, ${props.count}`
      }
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={props.onPress}
      className={cn(
        "h-8 flex-row items-center gap-1.5 rounded-full border px-3",
        props.tone === "warning" ? "border-warning-border bg-warning" : "border-border bg-subtle",
      )}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      {props.icon === undefined ? null : (
        <SymbolView
          name={props.icon}
          size={13}
          tintColorClassName={props.iconTintClassName ?? "accent-foreground-muted"}
          type="monochrome"
          weight="semibold"
        />
      )}
      <Text
        className={cn("text-[13px] text-foreground", props.tone === "warning" && "font-t3-medium")}
      >
        {props.label}
      </Text>
      {props.count === undefined ? null : (
        <Text className="text-[13px] tabular-nums text-foreground-muted">{props.count}</Text>
      )}
    </Pressable>
  );
}

const shownHomeKey = (shown: { readonly environmentId: string; readonly threadId: string }) =>
  homeKey({
    environmentId: EnvironmentId.make(shown.environmentId),
    threadId: ThreadId.make(shown.threadId),
  });

export function HomeChildrenPills(props: {
  readonly environmentId: string;
  readonly threadId: string;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const home = useAtomValue(homeChildrenAtom(shownHomeKey(props)));
  const texting = useHomeTexting(
    EnvironmentId.make(props.environmentId),
    ThreadId.make(props.threadId),
  );
  const needs = home.needsYou.length;
  const running = home.running.length;
  const prs = home.openPullRequests.length;
  const open = (tab: Tab) => {
    void Haptics.selectionAsync();
    Keyboard.dismiss();
    navigation.navigate("HomeChildren", {
      tab,
      environmentId: props.environmentId,
      threadId: props.threadId,
    });
  };
  if (texting) {
    return (
      <View className="flex-row px-4 pt-1 pb-2">
        {needs > 0 ? (
          <Pill
            tone="warning"
            icon="questionmark.bubble"
            iconTintClassName="accent-warning-foreground"
            label={gt`${plural({ count: needs }, { one: part`${{ count: needs }} needs you`, other: part`${{ count: needs }} need you` })}`}
            onPress={() => open("threads")}
          />
        ) : (
          <Text className="h-8 px-1 text-[13px] leading-8 text-foreground-muted">
            {gt`Nothing needs you`}
          </Text>
        )}
      </View>
    );
  }
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-2 px-4 pt-1 pb-2"
    >
      {needs > 0 ? (
        <Pill
          tone="warning"
          icon="questionmark.bubble"
          iconTintClassName="accent-warning-foreground"
          label={gt`Needs you`}
          count={needs}
          onPress={() => open("threads")}
        />
      ) : null}
      <Pill
        icon={running > 0 ? "circle.dashed" : undefined}
        iconTintClassName="accent-adaptive-sky-600-400"
        label={running > 0 ? gt({ context: "thread status" })`Working` : gt`Threads`}
        count={running > 0 ? running : undefined}
        onPress={() => open("threads")}
      />
      {prs > 0 ? (
        <Pill
          icon={PullRequestGlyph.pullRequest}
          iconTintClassName="accent-adaptive-emerald-700-300"
          label={gt({ context: "pull requests" })`PRs`}
          count={prs}
          onPress={() => open("prs")}
        />
      ) : null}
    </ScrollView>
  );
}

export function HomeChildrenSheet({
  route,
}: StaticScreenProps<{
  readonly tab: Tab;
  readonly environmentId: string;
  readonly threadId: string;
}>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const home = useAtomValue(homeChildrenAtom(shownHomeKey(route.params)));
  const [tab, setTab] = useState<Tab>(route.params.tab);
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Home's threads`} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          <TabSwitch home={home} tab={tab} onChange={setTab} />
          {tab === "threads" ? <ThreadsList home={home} /> : <PullRequestsList home={home} />}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

function TabSwitch(props: {
  readonly home: HomeChildren;
  readonly tab: Tab;
  readonly onChange: (tab: Tab) => void;
}) {
  const gt = useGT();
  const prs = props.home.openPullRequests.length;
  const tabs: ReadonlyArray<readonly [Tab, string, number]> = [
    ["threads", gt`Threads`, props.home.total],
    ...(prs > 0 || props.tab === "prs"
      ? [["prs", gt({ context: "pull requests" })`PRs`, prs] as const]
      : []),
  ];
  return (
    <View className="flex-row gap-1 px-3 pt-2 pb-1">
      {tabs.map(([tab, label, count]) => (
        <Pressable
          key={tab}
          accessibilityRole="tab"
          accessibilityState={{ selected: props.tab === tab }}
          onPress={() => props.onChange(tab)}
          className={cn(
            "h-8 flex-row items-center gap-1.5 rounded-full px-3",
            props.tab === tab ? "bg-subtle-strong" : "bg-transparent",
          )}
        >
          <Text
            className={cn(
              "text-[13px]",
              props.tab === tab ? "font-t3-medium text-foreground" : "text-foreground-muted",
            )}
          >
            {label}
          </Text>
          <Text className="text-[13px] tabular-nums text-foreground-muted">{count}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function ThreadsList(props: { readonly home: HomeChildren }) {
  const { home } = props;
  const navigation = useNavigation();
  const nowMs = useVisibleSecondClock(home.running.length > 0);
  const [showAll, setShowAll] = useState(false);
  const active = [...home.needsYou, ...home.running];
  const recent = showAll ? home.recent : home.recent.slice(0, RECENT_SHOWN);
  if (active.length + recent.length === 0) {
    return (
      <Text className="px-4 py-4 text-sm text-foreground-muted">
        <T>Home hasn't started any threads yet.</T>
      </Text>
    );
  }
  const row = (child: HomeChild) => (
    <ChildRow
      key={scopedThreadKey(child.ref)}
      child={child}
      nowMs={nowMs}
      onPress={() => {
        void Haptics.selectionAsync();
        navigation.dispatch(
          StackActions.replace("Thread", {
            environmentId: child.ref.environmentId,
            threadId: child.ref.threadId,
          }),
        );
      }}
    />
  );
  return (
    <View className="px-2 pb-2">
      {active.map(row)}
      {recent.length > 0 ? (
        <Text className="px-2 pt-3 pb-1 text-xs font-t3-medium text-foreground-muted">
          <T>Recent</T>
        </Text>
      ) : null}
      {recent.map(row)}
      {!showAll && home.recent.length > RECENT_SHOWN ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setShowAll(true)}
          className="min-h-11 justify-center px-2"
        >
          <Text className="text-sm text-foreground-muted">
            <T>More</T>
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function childLook(child: HomeChild) {
  if (child.need === "approval") return STATUS_LABEL_BY_STATUS.approval;
  if (child.need === "question") return STATUS_LABEL_BY_STATUS.input;
  if (child.state === "running") return STATUS_LABEL_BY_STATUS.working;
  if (child.state === "failed") return STATUS_LABEL_BY_STATUS.failed;
  return DONE_STATUS_LABEL;
}

function ChildRow(props: {
  readonly child: HomeChild;
  readonly nowMs: number;
  readonly onPress: () => void;
}) {
  const { child } = props;
  const gt = useGT();
  const messages = useMessages();
  const { machineByEnvironmentId } = useAtomValue(threadListEnvironmentsAtom);
  const look = childLook(child);
  const needsYou = child.state === "needs-you";
  const trailing = needsYou
    ? child.need === "approval"
      ? gt({ context: "thread status" })`Approval`
      : gt({ context: "thread status, waiting for an answer" })`Question`
    : relativeTime(child.since, props.nowMs, messages);
  const machine = child.remote ? machineByEnvironmentId.get(child.ref.environmentId) : undefined;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${child.title}, ${trailing}`}
      onPress={props.onPress}
      className={cn(
        "min-h-11 flex-row items-center gap-2.5 rounded-xl px-2 py-2.5",
        needsYou ? "bg-warning/10 active:bg-warning/20" : "active:bg-subtle",
      )}
    >
      {look === undefined ? null : (
        <SymbolView
          name={look.icon}
          size={14}
          tintColorClassName={look.iconTintClassName}
          type="monochrome"
          weight="semibold"
        />
      )}
      <Text
        numberOfLines={1}
        className={cn("shrink text-sm text-foreground", needsYou && "font-t3-medium")}
      >
        {child.title}
      </Text>
      {machine === undefined ? null : (
        <EnvironmentMachineSymbol
          kind={machine}
          size={13}
          tintColorClassName="accent-foreground-muted"
        />
      )}
      <Text
        className={cn(
          "ml-auto text-xs tabular-nums",
          needsYou ? cn("font-t3-medium", look?.className) : "text-foreground-muted",
        )}
      >
        {trailing}
      </Text>
    </Pressable>
  );
}

function PullRequestsList(props: { readonly home: HomeChildren }) {
  const openPullRequest = useOpenPullRequest({ replace: true });
  const pullRequests = props.home.openPullRequests;
  if (pullRequests.length === 0) {
    return (
      <Text className="px-4 py-4 text-sm text-foreground-muted">
        <T>No open PRs from Home's threads.</T>
      </Text>
    );
  }
  return (
    <View className="px-2 pb-2">
      {pullRequests.map((pullRequest) => (
        <Pressable
          key={pullRequest.url}
          accessibilityRole="link"
          onPress={() => void openPullRequest(pullRequest.url)}
          className="min-h-11 flex-row items-center gap-2.5 rounded-xl px-2 py-2.5 active:bg-subtle"
        >
          <SymbolView
            name={PullRequestGlyph.pullRequest}
            size={14}
            tintColorClassName="accent-adaptive-emerald-700-300"
            type="monochrome"
          />
          <Text className="text-sm tabular-nums text-foreground-muted">#{pullRequest.number}</Text>
          <Text numberOfLines={1} className="flex-1 text-sm text-foreground">
            {pullRequest.title}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
