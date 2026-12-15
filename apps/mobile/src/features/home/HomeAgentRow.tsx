import { useAtomValue } from "@effect/atom-react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { type HomeHost, homeKey } from "@t3tools/client-runtime/state/home";
import { homeRowSummary } from "@t3tools/client-runtime/state/home-row";
import {
  workingDurationShownMs,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { homeChildrenAtom } from "../../state/home";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { DONE_STATUS_LABEL, STATUS_LABEL_BY_STATUS } from "../threads/thread-list-v2-items";
import { useVisibleSecondClock } from "../threads/use-visible-second-clock";
import type { HomeListFilterMenuEnvironment } from "./home-list-filter-menu";
import { homeRowDetail } from "./homeRowStatus";

const UNREACHABLE_PHASES: ReadonlySet<EnvironmentConnectionPhase> = new Set([
  "offline",
  "reconnecting",
  "error",
  "unsupported",
]);

export function HomeAgentRow(props: {
  readonly home: HomeHost;
  readonly thread: EnvironmentThreadShell | undefined;
  readonly environments: ReadonlyArray<
    HomeListFilterMenuEnvironment & Pick<WorkspaceEnvironment, "connectionState">
  >;
  readonly onOpen: (params: { environmentId: string; threadId: string }) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { home: ref } = props;
  const { machineByEnvironmentId } = useAtomValue(threadListEnvironmentsAtom);
  const children = useAtomValue(homeChildrenAtom(homeKey(ref)));
  const environment = props.environments.find(
    (candidate) => candidate.environmentId === ref.environmentId,
  );
  const place = environment?.label.trim() || gt`another environment`;
  const summary = homeRowSummary(
    props.thread,
    children,
    environment !== undefined && UNREACHABLE_PHASES.has(environment.connectionState),
  );
  const offline = summary.status === "offline";
  const status =
    summary.status === "done" ? DONE_STATUS_LABEL : STATUS_LABEL_BY_STATUS[summary.status];
  const label = status?.label ? messages(status.label) : null;
  const start = Date.parse(summary.since ?? "");
  const elapsedMs = useVisibleSecondClock(Number.isFinite(start), (now) =>
    workingDurationShownMs(toServerClock(summary.environmentId ?? ref.environmentId, now) - start),
  );
  const detail = homeRowDetail(summary, elapsedMs, messages);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[gt`Home on ${{ environment: place }}`, label, detail]
        .filter(Boolean)
        .join(", ")}
      onPress={() =>
        props.onOpen({ environmentId: String(ref.environmentId), threadId: String(ref.threadId) })
      }
      className="mx-4 mt-2 flex-row gap-2.5 rounded-xl bg-thread-selected px-3 py-2.5"
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <View className="pt-0.5">
        <EnvironmentMachineSymbol
          kind={machineByEnvironmentId.get(ref.environmentId) ?? "server"}
          size={16}
          tintColorClassName="accent-thread-selected-foreground-muted"
        />
      </View>
      <View className="min-w-0 flex-1 gap-1">
        <View className="flex-row items-center gap-2">
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            className={cn(
              "min-w-0 flex-1 text-sm font-t3-medium",
              offline ? "text-thread-selected-foreground-muted" : "text-thread-selected-foreground",
            )}
          >
            {place}
          </Text>
          {status ? (
            <View className="max-w-[60%] flex-row items-center gap-1">
              <SymbolView
                name={status.icon}
                size={13}
                tintColorClassName={
                  offline ? "accent-thread-selected-foreground-muted" : status.iconTintClassName
                }
                type="monochrome"
                weight="semibold"
              />
              <Text
                numberOfLines={1}
                className={cn(
                  "shrink text-xs font-t3-bold",
                  offline ? "text-thread-selected-foreground-muted" : status.className,
                )}
              >
                {label}
              </Text>
            </View>
          ) : null}
        </View>
        <Text numberOfLines={1} className="text-xs text-thread-selected-foreground-muted">
          {detail}
        </Text>
      </View>
    </Pressable>
  );
}
