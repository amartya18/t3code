import { Divider, HStack, Image, Link, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import type { ComponentProps, ReactElement } from "react";
import {
  accessibilityElement,
  accessibilityHidden,
  accessibilityLabel,
  activityBackgroundTint,
  buttonStyle,
  font,
  foregroundStyle,
  frame,
  layoutPriority,
  lineLimit,
  monospacedDigit,
  padding,
  resizable,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import {
  createLiveActivity,
  type LiveActivityComponent,
  type LiveActivityLayout,
} from "expo-widgets";

type LiveActivityEnvironment = Parameters<LiveActivityComponent<AgentActivityProps>>[1];

export type AgentActivityPhase =
  | "starting"
  | "running"
  | "waiting_for_approval"
  | "waiting_for_input"
  | "completed"
  | "failed"
  | "stale";

export interface AgentActivityRowProps {
  readonly environmentId: string;
  readonly threadId: string;
  readonly projectTitle: string;
  readonly threadTitle: string;
  readonly modelTitle: string;
  readonly phase: AgentActivityPhase;
  readonly status: string;
  readonly updatedAt: string;
  readonly deepLink: string;
  readonly openPullRequestCount?: number | undefined;
}

/**
 * Copy for the widget extension, which runs without the app's catalogs. Count-keyed tables hold
 * one string per count. Live Activities updated by push have none and fall back to English.
 */
export interface AgentActivityText {
  readonly home: string;
  readonly homeWorking: string;
  readonly outOfDate: string;
  readonly failed: string;
  readonly done: string;
  readonly noActiveAgents: string;
  readonly active: Readonly<Record<string, string>>;
  readonly needAttention: Readonly<Record<string, string>>;
  readonly needYou: Readonly<Record<string, string>>;
  readonly working: Readonly<Record<string, string>>;
  readonly openPullRequests: Readonly<Record<string, string>>;
}

export interface AgentActivityProps {
  readonly text?: AgentActivityText;
  readonly title: string;
  readonly subtitle: string;
  readonly activeCount: number;
  readonly updatedAt: string;
  readonly activities: ReadonlyArray<AgentActivityRowProps>;
  readonly needCount?: number | undefined;
  readonly openPullRequestCount?: number | undefined;
  readonly homeDeepLink?: string | undefined;
}

// Widget serialization excludes module helpers; use only imported view/modifier factories.
function AgentActivity(
  props: AgentActivityProps,
  environment: LiveActivityEnvironment,
): LiveActivityLayout {
  "widget";

  const text = props.text;
  type Foreground = Parameters<typeof foregroundStyle>[0];
  const primaryForeground = { type: "hierarchical", style: "primary" } as const;
  const secondaryForeground = { type: "hierarchical", style: "secondary" } as const;
  const tertiaryForeground = { type: "hierarchical", style: "tertiary" } as const;
  const monochrome =
    environment.widgetRenderingMode === "accented" || environment.widgetRenderingMode === "vibrant";

  // iPhone uses dark Live Activity material, macOS light; choose the web palette variant by color scheme.
  const isLightScheme = environment.colorScheme === "light";
  type Tone = "need" | "work" | "done" | "failed" | "stale";
  const toneColor = (tone: Tone): Foreground => {
    if (environment.isLuminanceReduced) return secondaryForeground;
    if (monochrome) return primaryForeground;
    switch (tone) {
      case "need":
        return isLightScheme ? "#b45309" : "#fcd34d";
      case "work":
        return isLightScheme ? "#0284c7" : "#7dd3fc";
      case "done":
        return isLightScheme ? "#047857" : "#6ee7b7";
      case "failed":
        return isLightScheme ? "#dc2626" : "#fca5a5";
      case "stale":
        return secondaryForeground;
    }
  };

  const isWaiting = (row: AgentActivityRowProps) =>
    row.phase === "waiting_for_approval" || row.phase === "waiting_for_input";
  const isWorking = (row: AgentActivityRowProps) =>
    row.phase === "running" || row.phase === "starting";
  const isHome = (row: AgentActivityRowProps) => row.threadId.startsWith("home:");
  const isHomeLaunched = (row: AgentActivityRowProps) => row.threadId.startsWith("home-launched:");

  const activities = props.activities;
  const homeRow = activities.find(isHome);
  const hasHome = homeRow !== undefined || props.homeDeepLink !== undefined;
  const threadRows = activities.filter((row) => !isHome(row));
  const needRows = activities.filter(isWaiting);
  const needCount = props.needCount ?? needRows.length;
  const homeWorking = homeRow !== undefined && isWorking(homeRow);
  const workingCount = Math.max(0, props.activeCount - needCount - (homeWorking ? 1 : 0));
  const pullRequestCount = props.openPullRequestCount ?? 0;
  const stale = environment.isStale && props.activeCount > 0;
  const topState = needCount > 0 ? "need" : homeWorking || workingCount > 0 ? "work" : "done";
  const headerTone: Tone = stale ? "stale" : topState;
  const tint = toneColor(headerTone);

  // Widget taps target the containing app, so its production scheme is safe in every build.
  const appLink = (path: string | undefined) =>
    path && path.startsWith("/") && !path.startsWith("//") ? `t3code://${path.slice(1)}` : null;
  const homePath = props.homeDeepLink ?? homeRow?.deepLink;
  const homeLink = appLink(homePath);
  const rowLink = (row: AgentActivityRowProps) =>
    appLink(isHomeLaunched(row) && !isWaiting(row) ? (homePath ?? row.deepLink) : row.deepLink);
  const tapLink = appLink(needRows[0]?.deepLink ?? homePath ?? activities[0]?.deepLink);
  const linkModifiers = tapLink ? [widgetURL(tapLink)] : [];

  type SFName = NonNullable<ComponentProps<typeof Image>["systemName"]>;
  // oxlint-disable-next-line t3code/no-mobile-pull-request-glyph-literals -- the widget runs as a serialized string, so it copies PullRequestGlyph.pullRequest from src/features/pull-requests/pullRequestGlyphs.ts
  const pullRequestSymbol: SFName = "arrow.triangle.pull";
  const staleSymbol: SFName = "clock.arrow.circlepath";
  const rowSymbol = (row: AgentActivityRowProps): SFName => {
    switch (row.phase) {
      case "waiting_for_approval":
        return "exclamationmark.circle.fill";
      case "waiting_for_input":
        return "questionmark.circle.fill";
      case "starting":
      case "running":
        return "circle.dashed";
      case "completed":
        return "checkmark.circle.fill";
      case "failed":
        return "xmark.octagon.fill";
      case "stale":
        return staleSymbol;
    }
  };
  const rowTone = (row: AgentActivityRowProps): Tone => {
    switch (row.phase) {
      case "waiting_for_approval":
      case "waiting_for_input":
        return "need";
      case "starting":
      case "running":
        return stale ? "stale" : "work";
      case "completed":
        return "done";
      case "failed":
        return "failed";
      case "stale":
        return "stale";
    }
  };
  const needSymbol: SFName = needRows[0] ? rowSymbol(needRows[0]) : "exclamationmark.circle.fill";

  const needYouLabel = (count: number) =>
    text?.needYou[String(count)] ?? `${count} need${count === 1 ? "s" : ""} you`;
  const workingLabel = (count: number) => text?.working?.[String(count)] ?? `${count} working`;
  const pullRequestLabel = (count: number) =>
    text?.openPullRequests?.[String(count)] ?? `${count} open PR${count === 1 ? "" : "s"}`;
  const homeWorkingLabel = text?.homeWorking ?? "Home is working";
  const outOfDateLabel = text?.outOfDate ?? "Out of date";

  // SF Symbols, like the logo, ignore frame/foregroundStyle applied directly to
  // the image; size + tint them through a container the resizable symbol fills.
  const renderGlyph = (systemName: SFName, size: number, color: Foreground) => (
    <HStack modifiers={[frame({ width: size, height: size }), foregroundStyle(color)]}>
      <Image systemName={systemName} modifiers={[resizable()]} />
    </HStack>
  );
  const renderLogo = (height: number) => (
    <HStack
      modifiers={[frame({ width: height * 1.5, height }), foregroundStyle(primaryForeground)]}
    >
      <Image assetName="T3Mark" modifiers={[resizable()]} />
    </HStack>
  );
  const renderCount = (systemName: SFName, tone: Tone, count: number, size: number) => (
    <HStack spacing={3} alignment="center" modifiers={[layoutPriority(2)]}>
      {renderGlyph(systemName, size, toneColor(tone))}
      {count > 0 ? (
        <Text
          modifiers={[
            font({ weight: "semibold", size }),
            foregroundStyle(toneColor(tone)),
            monospacedDigit(),
          ]}
        >
          {`${count}`}
        </Text>
      ) : null}
    </HStack>
  );

  const linkedToHome = (content: ReactElement) =>
    homeLink ? <Link destination={homeLink}>{content}</Link> : content;

  const renderTitle = (size: number) => (
    <HStack spacing={6} alignment="center">
      {hasHome ? renderGlyph("house.fill", size + 1, tint) : renderLogo(size - 1)}
      <Text
        modifiers={[
          font({ weight: "semibold", size }),
          foregroundStyle(primaryForeground),
          lineLimit(1),
        ]}
      >
        {hasHome ? (text?.home ?? "Home") : props.title}
      </Text>
    </HStack>
  );

  const countsLabel = [
    ...(needCount > 0 ? [needYouLabel(needCount)] : []),
    ...(workingCount > 0 ? [workingLabel(workingCount)] : homeWorking ? [homeWorkingLabel] : []),
    ...(pullRequestCount > 0 ? [pullRequestLabel(pullRequestCount)] : []),
  ].join(", ");
  const renderCounts = (size: number) =>
    stale ? (
      <HStack
        spacing={4}
        alignment="center"
        modifiers={[
          layoutPriority(2),
          accessibilityElement("ignore"),
          accessibilityLabel(outOfDateLabel),
        ]}
      >
        {renderGlyph(staleSymbol, size, secondaryForeground)}
        <Text
          modifiers={[
            font({ weight: "semibold", size }),
            foregroundStyle(secondaryForeground),
            lineLimit(1),
          ]}
        >
          {outOfDateLabel}
        </Text>
      </HStack>
    ) : (
      <HStack
        spacing={10}
        alignment="center"
        modifiers={[
          layoutPriority(2),
          accessibilityElement("ignore"),
          accessibilityLabel(countsLabel),
        ]}
      >
        {needCount > 0 ? renderCount(needSymbol, "need", needCount, size) : null}
        {workingCount > 0 || homeWorking
          ? renderCount("circle.dashed", "work", workingCount, size)
          : null}
        {pullRequestCount > 0
          ? renderCount(pullRequestSymbol, "done", pullRequestCount, size)
          : null}
      </HStack>
    );

  const renderHeader = (size: number) =>
    linkedToHome(
      <HStack spacing={6} alignment="center">
        {renderTitle(size)}
        <Spacer minLength={8} />
        {renderCounts(size - 1)}
      </HStack>,
    );

  const renderRow = (row: AgentActivityRowProps, size: number) => {
    const homeLaunched = isHomeLaunched(row);
    const rowPullRequests = row.openPullRequestCount ?? 0;
    const label = [
      row.threadTitle,
      row.status,
      ...(homeLaunched ? [] : [row.projectTitle]),
      ...(rowPullRequests > 0 ? [pullRequestLabel(rowPullRequests)] : []),
    ].join(", ");
    const content = (
      <HStack
        spacing={7}
        alignment="center"
        modifiers={[accessibilityElement("ignore"), accessibilityLabel(label)]}
      >
        {renderGlyph(rowSymbol(row), size, toneColor(rowTone(row)))}
        <Text
          modifiers={[
            font({ weight: isWaiting(row) ? "semibold" : "regular", size }),
            foregroundStyle(primaryForeground),
            lineLimit(1),
            layoutPriority(1),
          ]}
        >
          {row.threadTitle}
        </Text>
        {homeLaunched ? renderGlyph("house.fill", size - 5, tertiaryForeground) : null}
        <Spacer minLength={6} />
        {homeLaunched ? null : (
          <Text
            modifiers={[
              font({ size: size - 3 }),
              foregroundStyle(tertiaryForeground),
              lineLimit(1),
            ]}
          >
            {row.projectTitle}
          </Text>
        )}
        {rowPullRequests > 0
          ? renderCount(pullRequestSymbol, "done", rowPullRequests, size - 3)
          : null}
      </HStack>
    );
    const link = rowLink(row);
    return link ? (
      <Link
        key={`${row.environmentId}/${row.threadId}`}
        destination={link}
        modifiers={[buttonStyle("plain")]}
      >
        {content}
      </Link>
    ) : (
      content
    );
  };

  const renderRows = (count: number, size: number, spacing: number) => (
    <VStack alignment="leading" spacing={spacing}>
      {threadRows.slice(0, count).map((row) => renderRow(row, size))}
    </VStack>
  );

  const islandSymbol: SFName = stale
    ? staleSymbol
    : topState === "need"
      ? needSymbol
      : topState === "work"
        ? "circle.dashed"
        : pullRequestCount > 0
          ? pullRequestSymbol
          : "checkmark.circle.fill";
  const islandCount = stale
    ? 0
    : topState === "need"
      ? needCount
      : topState === "work"
        ? workingCount
        : pullRequestCount;
  const islandLabel = stale
    ? outOfDateLabel
    : topState === "need"
      ? needYouLabel(needCount)
      : topState === "work"
        ? workingCount > 0
          ? workingLabel(workingCount)
          : homeWorkingLabel
        : pullRequestCount > 0
          ? pullRequestLabel(pullRequestCount)
          : (text?.done ?? "Done");
  const renderIslandCount = (size: number) => (
    <Text modifiers={[font({ weight: "bold", size }), foregroundStyle(tint), monospacedDigit()]}>
      {`${islandCount}`}
    </Text>
  );

  return {
    banner: (
      <VStack
        alignment="leading"
        spacing={8}
        modifiers={[
          padding({ horizontal: 16, vertical: 12 }),
          // A clear tint reveals iOS 26's glass material; older hosts keep the standard surface.
          activityBackgroundTint(environment.isLiquidGlassAvailable ? "clear" : null),
          ...linkModifiers,
        ]}
      >
        {renderHeader(15)}
        {threadRows.length > 0 ? <Divider /> : null}
        {threadRows.length > 0 ? renderRows(4, 15, 7) : null}
      </VStack>
    ),
    bannerSmall: (
      <VStack alignment="leading" spacing={5} modifiers={[padding({ all: 10 }), ...linkModifiers]}>
        {renderHeader(12)}
        {renderRows(2, 12, 4)}
      </VStack>
    ),
    compactLeading: (
      <HStack
        modifiers={[
          padding({ leading: 2 }),
          accessibilityElement("ignore"),
          accessibilityLabel(islandLabel),
          ...linkModifiers,
        ]}
      >
        {renderGlyph(islandSymbol, 15, tint)}
      </HStack>
    ),
    compactTrailing: (
      <HStack modifiers={[padding({ trailing: 2 }), accessibilityHidden(), ...linkModifiers]}>
        {islandCount > 0 ? renderIslandCount(14) : null}
      </HStack>
    ),
    minimal: (
      <HStack
        spacing={1}
        alignment="center"
        modifiers={[
          accessibilityElement("ignore"),
          accessibilityLabel(islandLabel),
          ...linkModifiers,
        ]}
      >
        {renderGlyph(islandSymbol, islandCount > 0 ? 12 : 15, tint)}
        {islandCount > 0 ? renderIslandCount(12) : null}
      </HStack>
    ),
    expandedLeading: linkedToHome(
      <HStack modifiers={[padding({ leading: 6, vertical: 4 })]}>{renderTitle(15)}</HStack>,
    ),
    expandedCenter: null,
    expandedTrailing: linkedToHome(
      <HStack modifiers={[padding({ trailing: 6, vertical: 4 })]}>{renderCounts(14)}</HStack>,
    ),
    expandedBottom: (
      <VStack modifiers={[padding({ horizontal: 8, vertical: 2 }), ...linkModifiers]}>
        {renderRows(3, 15, 7)}
      </VStack>
    ),
  };
}

export default createLiveActivity<AgentActivityProps>("AgentActivity", AgentActivity);
