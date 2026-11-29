import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Keyboard, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView, type AppSymbolViewProps } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { useNavigateToPullRequest } from "../../native/useOpenPullRequest";
import { useThreadShells } from "../../state/entities";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { DONE_STATUS_LABEL, STATUS_LABEL_BY_STATUS } from "../threads/thread-list-v2-items";
import { useVisibleSecondClock } from "../threads/use-visible-second-clock";
import {
  deriveHomeChildren,
  formatHomeChildElapsed,
  isSameLocalDay,
  type HomeChild,
  type HomeChildren,
  type HomePullRequest,
} from "./homeChildren";

type Tab = "threads" | "prs";
type PanelVariant = "sheet" | "inline";

let panelVariant: PanelVariant = "sheet";
const panelVariantListeners = new Set<() => void>();
function setPanelVariant(next: PanelVariant) {
  panelVariant = next;
  for (const listener of panelVariantListeners) listener();
}
function usePanelVariant(): PanelVariant {
  return useSyncExternalStore(
    (listener) => {
      panelVariantListeners.add(listener);
      return () => panelVariantListeners.delete(listener);
    },
    () => panelVariant,
  );
}

export function useHomeChildren(): HomeChildren {
  return deriveHomeChildren(useThreadShells());
}

function Pill(props: {
  readonly icon?: AppSymbolViewProps["name"];
  readonly iconTintClassName?: string;
  readonly label: string;
  readonly count?: number;
  readonly tone?: "warning";
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.selected }}
      accessibilityLabel={
        props.count === undefined ? props.label : `${props.label}, ${props.count}`
      }
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={props.onPress}
      className={cn(
        "h-8 flex-row items-center gap-1.5 rounded-full border px-3",
        props.tone === "warning"
          ? "border-warning-border bg-warning/15"
          : props.selected
            ? "border-border bg-subtle-strong"
            : "border-border bg-subtle",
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
        className={cn(
          "text-[13px]",
          props.tone === "warning" ? "font-t3-medium text-foreground" : "text-foreground",
        )}
      >
        {props.label}
      </Text>
      {props.count === undefined ? null : (
        <Text className="text-[13px] tabular-nums text-foreground-muted">{props.count}</Text>
      )}
    </Pressable>
  );
}

export function HomeChildrenPills() {
  const gt = useGT();
  const navigation = useNavigation();
  const children = useHomeChildren();
  const variant = usePanelVariant();
  const [inlineTab, setInlineTab] = useState<Tab | null>(null);
  const needs = children.needsYou.length;
  const running = children.running.length;
  const prs = children.openPullRequests.length;
  const openTab = (tab: Tab) => {
    void Haptics.selectionAsync();
    Keyboard.dismiss();
    if (variant === "sheet") {
      navigation.navigate("HomeChildren", { tab });
      return;
    }
    setInlineTab((current) => (current === tab ? null : tab));
  };
  const panelTab = variant === "inline" ? inlineTab : null;
  return (
    <View>
      {panelTab === null ? null : (
        <HomeChildrenInlinePanel
          data={children}
          tab={panelTab}
          onTabChange={setInlineTab}
          onClose={() => setInlineTab(null)}
        />
      )}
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
            label={gt("Needs you")}
            count={needs}
            selected={panelTab === "threads"}
            onPress={() => openTab("threads")}
          />
        ) : null}
        <Pill
          icon={running > 0 ? "circle.dashed" : undefined}
          iconTintClassName="accent-adaptive-sky-600-400"
          label={running > 0 ? gt("Working") : gt("Threads")}
          count={running > 0 ? running : undefined}
          selected={panelTab === "threads"}
          onPress={() => openTab("threads")}
        />
        {prs > 0 ? (
          <Pill
            icon={PullRequestGlyph.pullRequest}
            iconTintClassName="accent-adaptive-emerald-700-300"
            label={gt("PRs")}
            count={prs}
            selected={panelTab === "prs"}
            onPress={() => openTab("prs")}
          />
        ) : null}
      </ScrollView>
    </View>
  );
}

function HomeChildrenInlinePanel(props: {
  readonly data: HomeChildren;
  readonly tab: Tab;
  readonly onTabChange: (tab: Tab) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const navigateToPullRequest = useNavigateToPullRequest();
  const { height } = useWindowDimensions();
  return (
    <View
      className="mx-3 mb-2 overflow-hidden rounded-2xl border border-border bg-sheet"
      style={{ maxHeight: Math.min(360, height * 0.42) }}
    >
      <View className="flex-row items-center pr-1">
        <TabSwitch data={props.data} tab={props.tab} onChange={props.onTabChange} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Minimize")}
          hitSlop={8}
          onPress={props.onClose}
          className="ml-auto size-9 items-center justify-center"
        >
          <SymbolView
            name="chevron.down"
            size={14}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
          />
        </Pressable>
      </View>
      <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled">
        <HomeChildrenList
          data={props.data}
          tab={props.tab}
          onOpenThread={(child) => {
            props.onClose();
            navigation.dispatch(
              StackActions.push("Thread", {
                environmentId: child.ref.environmentId,
                threadId: child.ref.threadId,
              }),
            );
          }}
          onOpenPullRequest={(pr) =>
            void navigateToPullRequest(pr.url, {
              environmentId: pr.environmentId,
              projectId: pr.projectId,
            })
          }
        />
        <PanelVariantToggle />
      </ScrollView>
    </View>
  );
}

export function HomeChildrenSheet({ route }: StaticScreenProps<{ readonly tab: Tab }>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const children = useHomeChildren();
  const [tab, setTab] = useState<Tab>(route.params.tab);
  const navigateToPullRequest = useNavigateToPullRequest({ replace: true });
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt("Home's threads")} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          <TabSwitch data={children} tab={tab} onChange={setTab} />
          <HomeChildrenList
            data={children}
            tab={tab}
            onOpenThread={(child) => {
              void Haptics.selectionAsync();
              navigation.dispatch(
                StackActions.replace("Thread", {
                  environmentId: child.ref.environmentId,
                  threadId: child.ref.threadId,
                }),
              );
            }}
            onOpenPullRequest={(pr) =>
              void navigateToPullRequest(pr.url, {
                environmentId: pr.environmentId,
                projectId: pr.projectId,
              })
            }
          />
          <PanelVariantToggle />
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

function TabSwitch(props: {
  readonly data: HomeChildren;
  readonly tab: Tab;
  readonly onChange: (tab: Tab) => void;
}) {
  const gt = useGT();
  const prs = props.data.openPullRequests.length;
  const tabs: ReadonlyArray<readonly [Tab, string, number]> = [
    ["threads", gt("Threads"), props.data.total],
    ...(prs > 0 || props.tab === "prs" ? [["prs", gt("PRs"), prs] as const] : []),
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

function HomeChildrenList(props: {
  readonly data: HomeChildren;
  readonly tab: Tab;
  readonly onOpenThread: (child: HomeChild) => void;
  readonly onOpenPullRequest: (pr: HomePullRequest) => void;
}) {
  const gt = useGT();
  const nowMs = useVisibleSecondClock(props.data.running.length > 0);
  const { needsYou, running, openPullRequests } = props.data;
  const doneToday = props.data.done.filter((child) => isSameLocalDay(nowMs, child.since));
  if (props.tab === "prs") {
    return openPullRequests.length === 0 ? (
      <EmptyLine>{gt("No open PRs from Home's threads.")}</EmptyLine>
    ) : (
      <View className="px-2 pb-2">
        {openPullRequests.map((pr) => (
          <Pressable
            key={pr.key}
            accessibilityRole="link"
            onPress={() => props.onOpenPullRequest(pr)}
            className="min-h-11 flex-row items-center gap-2.5 rounded-xl px-2 py-2.5 active:bg-subtle"
          >
            <SymbolView
              name={PullRequestGlyph.pullRequest}
              size={14}
              tintColorClassName="accent-adaptive-emerald-700-300"
              type="monochrome"
            />
            <Text className="text-sm tabular-nums text-foreground-muted">#{pr.number}</Text>
            <Text numberOfLines={1} className="flex-1 text-sm text-foreground">
              {pr.title}
            </Text>
          </Pressable>
        ))}
      </View>
    );
  }
  if (needsYou.length + running.length + doneToday.length === 0) {
    return <EmptyLine>{gt("Home hasn't started any threads today.")}</EmptyLine>;
  }
  const group = (title: string, rows: ReadonlyArray<HomeChild>, warning = false) =>
    rows.length === 0 ? null : (
      <View>
        <Text
          className={cn(
            "px-4 pt-3 pb-1 text-xs font-t3-medium",
            warning ? "text-warning-foreground" : "text-foreground-muted",
          )}
        >
          {title}
        </Text>
        <View className="px-2">
          {rows.map((child) => (
            <HomeChildRow
              key={`${child.ref.environmentId}:${child.ref.threadId}`}
              child={child}
              nowMs={nowMs}
              onPress={() => props.onOpenThread(child)}
            />
          ))}
        </View>
      </View>
    );
  return (
    <View className="pb-2">
      {group(gt("Needs you"), needsYou, true)}
      {group(gt("Working"), running)}
      {group(gt("Done today"), doneToday)}
    </View>
  );
}

function HomeChildRow(props: {
  readonly child: HomeChild;
  readonly nowMs: number;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const { child } = props;
  const look =
    child.state === "done"
      ? DONE_STATUS_LABEL
      : (STATUS_LABEL_BY_STATUS[child.status] ?? DONE_STATUS_LABEL);
  const needsYou = child.state === "needs-you";
  const trailing = needsYou
    ? child.status === "approval"
      ? gt("Approval")
      : gt("Input")
    : formatHomeChildElapsed(props.nowMs, child.since);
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
      <SymbolView
        name={look.icon}
        size={14}
        tintColorClassName={look.iconTintClassName}
        type="monochrome"
        weight="semibold"
      />
      <Text
        numberOfLines={1}
        className={cn("flex-1 text-sm text-foreground", needsYou && "font-t3-medium")}
      >
        {child.title}
      </Text>
      <Text
        className={cn(
          "text-xs tabular-nums",
          needsYou ? cn("font-t3-medium", look.className) : "text-foreground-muted",
        )}
      >
        {trailing}
      </Text>
    </Pressable>
  );
}

function EmptyLine(props: { readonly children: ReactNode }) {
  return <Text className="px-4 py-4 text-sm text-foreground-muted">{props.children}</Text>;
}

function PanelVariantToggle() {
  const gt = useGT();
  const variant = usePanelVariant();
  return (
    <View className="flex-row items-center gap-2 border-t border-border px-4 py-2">
      <Text className="text-[11px] text-foreground-muted">{gt("Prototype: open pills as")}</Text>
      {(["sheet", "inline"] as const).map((option) => (
        <Pressable
          key={option}
          accessibilityRole="button"
          accessibilityState={{ selected: variant === option }}
          hitSlop={6}
          onPress={() => setPanelVariant(option)}
          className={cn(
            "rounded-full px-2 py-0.5",
            variant === option ? "bg-foreground" : "bg-subtle",
          )}
        >
          <Text
            className={cn(
              "text-[11px]",
              variant === option ? "text-screen" : "text-foreground-muted",
            )}
          >
            {option === "sheet" ? gt("Bottom sheet") : gt("Inline panel")}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
