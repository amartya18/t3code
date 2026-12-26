import { useAtomValue } from "@effect/atom-react";
import { secondTick, toServerClock } from "@t3tools/client-runtime/clock";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { HomeChild, HomeChildren } from "@t3tools/client-runtime/state/home-children";
import {
  formatWorkingDurationLabel,
  workingDurationShownMs,
} from "@t3tools/client-runtime/state/models";
import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, part, plural, useGT, useMessages, type Msg } from "gt-react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  type LucideIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
  UnplugIcon,
  UserRoundIcon,
} from "lucide-react";
import { useSyncExternalStore } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { homeChildrenAtom } from "~/state/home";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { useUiStateStore } from "~/uiStateStore";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { ThreadHoverCardTrigger } from "../ThreadHoverCard";
import { MiddleTruncate } from "../ui/middle-truncate";
import { homeRowLines, homeRowSummary } from "./homeRow.fork";

const HOME_ROW_STATUS: Record<
  Exclude<ThreadListStatus, "ready"> | "done",
  { readonly label: string | Msg; readonly Icon: LucideIcon; readonly className: string }
> = {
  connecting: { label: msg("Connecting"), Icon: UnplugIcon, className: "text-muted-foreground" },
  reconnecting: {
    label: msg("Reconnecting"),
    Icon: UnplugIcon,
    className: "text-muted-foreground",
  },
  offline: { label: msg("Offline"), Icon: UnplugIcon, className: "text-muted-foreground" },
  preparing: {
    label: msg({ context: "thread status" })`Preparing`,
    Icon: CircleDashedIcon,
    className: "text-info-foreground",
  },
  working: {
    label: msg({ context: "thread status" })`Working`,
    Icon: CircleDashedIcon,
    className: "text-info-foreground",
  },
  waiting: {
    label: msg({ context: "thread status" })`Waiting`,
    Icon: CircleDotDashedIcon,
    className: "text-muted-foreground",
  },
  approval: {
    label: msg({ context: "thread status" })`Approval`,
    Icon: ShieldQuestionIcon,
    className: "text-warning-foreground",
  },
  input: {
    label: msg({ context: "thread status, waiting for user input" })`Input`,
    Icon: MessageCircleQuestionIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  action: {
    label: msg({
      context: "thread status: the agent waits until the user does something outside the thread",
    })`Needs you`,
    Icon: MessageCircleQuestionIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  request: {
    label: msg({ context: "thread status" })`Request`,
    Icon: UserRoundIcon,
    className: "text-guest-foreground",
  },
  limited: {
    label: msg({ context: "thread status" })`Limited`,
    Icon: CircleAlertIcon,
    className: "text-warning-foreground",
  },
  failed: {
    label: msg({ context: "thread status" })`Failed`,
    Icon: CircleAlertIcon,
    className: "text-error-foreground",
  },
  done: {
    label: msg({ context: "thread status" })`Done`,
    Icon: CircleCheckIcon,
    className: "text-success-foreground",
  },
};

const UNREACHABLE_PHASES = new Set(["offline", "reconnecting", "error", "unsupported"]);

export function SidebarHomeHeader() {
  const gt = useGT();
  return (
    <li className="flex h-7.5 shrink-0 items-center ps-(--sidebar-row-content-inset) text-xs font-medium text-muted-foreground">
      {gt`Home`}
    </li>
  );
}

function useHomeAge(environmentId: EnvironmentId | undefined, since: string | null | undefined) {
  const messages = useMessages();
  const start = since ? Date.parse(since) : NaN;
  const read = () =>
    environmentId && Number.isFinite(start)
      ? workingDurationShownMs(toServerClock(environmentId, secondTick.getSnapshot()) - start)
      : null;
  const elapsed = useSyncExternalStore(secondTick.subscribe, read, read);
  if (elapsed === null || !since) return "";
  return elapsed < 60_000
    ? formatWorkingDurationLabel(elapsed, messages)
    : formatCompactRelativeTime(since, messages, start + elapsed);
}

function ChildRow({ child }: { child: HomeChild }) {
  const messages = useMessages();
  const age = useHomeAge(child.ref.environmentId, child.need ? child.askedAt : child.since);
  const status =
    HOME_ROW_STATUS[
      child.state === "needs-you"
        ? child.need === "approval"
          ? "approval"
          : "input"
        : child.state === "running"
          ? "working"
          : child.state
    ];
  return (
    <li className="flex h-5.5 items-center gap-2 text-xs">
      <status.Icon
        aria-label={messages(status.label)}
        className={cn("size-3.5 shrink-0", status.className)}
      />
      <span className="min-w-0 truncate">{child.title}</span>
      {age && (
        <span className="ms-auto shrink-0 text-xs text-secondary-label tabular-nums">{age}</span>
      )}
    </li>
  );
}

function HomeCard({
  title,
  here,
  home,
  offline,
  age,
}: {
  title: string;
  here: boolean;
  home: HomeChildren;
  offline: boolean;
  age: string;
}) {
  const gt = useGT();
  const count = home.total;
  const launched = count
    ? gt`${plural({ count }, { one: part`${{ count }} thread launched`, other: part`${{ count }} threads launched` })}`
    : gt`No threads launched`;
  const recent = home.recent.slice(0, 5);
  const children = [
    ...home.needsYou,
    ...recent.filter((child) => child.state === "failed"),
    ...home.running,
    ...recent.filter((child) => child.state === "done"),
  ];
  return (
    <div className="max-h-[calc(var(--available-height)-1rem)] w-56 overflow-y-auto px-1 pt-1.5 pb-1 text-foreground">
      <div className="truncate text-sm font-medium">{title}</div>
      <div className="mt-px text-xs text-secondary-label">
        {offline
          ? age
            ? gt`Offline · last active ${{ age }} ago`
            : gt`Offline`
          : [here && gt`This device`, launched].filter(Boolean).join(" · ")}
      </div>
      {count > 0 && (
        <ul className="mt-2 flex flex-col gap-0.5">
          {children.map((child) => (
            <ChildRow key={scopedThreadKey(child.ref)} child={child} />
          ))}
          {home.openPullRequests.slice(0, 5).map((pr) => (
            <li key={pr.url} className="flex h-5.5 items-center gap-2 text-xs">
              <PullRequestGlyph.pullRequest
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 truncate">{pr.title}</span>
              <span className="ms-auto shrink-0 text-xs text-secondary-label tabular-nums">
                #{pr.number}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function fitHomeLines(container: HTMLDivElement | null) {
  if (!container || container.childElementCount < 2) return;
  const lines = Array.from(container.children);
  return observeResize([container, ...lines], () => {
    const available = container.clientWidth;
    const fit = lines.find((line) => line.clientWidth <= available) ?? lines.at(-1);
    for (const line of lines) line.toggleAttribute("data-fit", line === fit);
  });
}

export function SidebarHomeRow({
  threadRef,
  here,
  isActive,
  onActivate,
}: {
  threadRef: ScopedThreadRef;
  here: boolean;
  isActive: boolean;
  onActivate: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const key = scopedThreadKey(threadRef);
  const thread = useThreadShell(threadRef);
  const environment = useEnvironment(threadRef.environmentId);
  const home = useAtomValue(homeChildrenAtom(key));
  const visited = useUiStateStore((state) => state.threadLastVisitedAtById[key]);
  const summary = homeRowSummary(
    thread,
    home,
    visited,
    UNREACHABLE_PHASES.has(environment?.connection.phase ?? "connected"),
  );
  const offline = summary.status === "offline";
  const status = summary.status === "ready" ? null : HOME_ROW_STATUS[summary.status];
  const NeedIcon = home.needsYou.some((child) => child.need === "approval")
    ? ShieldQuestionIcon
    : MessageCircleQuestionIcon;
  const age = useHomeAge(summary.environmentId, summary.since);
  const lines = homeRowLines(summary, age, here, messages);
  const label = environment?.label ?? gt`another environment`;
  const title = gt`Home on ${{ environment: label }}`;

  return (
    <li className="shrink-0 list-none py-0.5">
      <ThreadHoverCardTrigger
        sideOffset={15}
        card={<HomeCard title={title} here={here} home={home} offline={offline} age={age} />}
        render={
          <div
            role="treeitem"
            tabIndex={-1}
            data-sidebar-row={`home:${key}`}
            aria-label={[
              title,
              status && messages(status.label),
              ...lines[0]!.parts.map((item) => item.text),
            ]
              .filter(Boolean)
              .join(", ")}
            aria-current={isActive ? "page" : undefined}
            data-testid="sidebar-home-row"
            className={cn(
              "flex w-full cursor-pointer flex-col rounded-md px-(--sidebar-row-content-inset) py-(--sidebar-content-inset) text-left text-sm font-medium outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              isActive
                ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
                : "text-sidebar-foreground hover:bg-sidebar-row-hover",
            )}
            onClick={() => onActivate(threadRef)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              onActivate(threadRef);
            }}
          />
        }
      >
        <div
          className={cn(
            "flex h-5 min-w-0 items-center gap-2.5",
            offline && "text-muted-foreground",
          )}
        >
          <EnvironmentMachineIcon
            kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
          <MiddleTruncate value={label} showTitle={false} />
          {status && (
            <span
              className={cn(
                "ms-auto inline-flex max-w-[60%] shrink-0 items-center gap-1 text-xs font-medium",
                status.className,
              )}
            >
              <status.Icon aria-hidden className="size-4 shrink-0" />
              <span role="status" className="truncate">
                {messages(status.label)}
              </span>
            </span>
          )}
        </div>
        <div
          key={lines.map((line) => line.key).join("-")}
          ref={fitHomeLines}
          aria-hidden
          className="relative mt-1 h-5 overflow-hidden text-xs font-normal whitespace-nowrap text-secondary-label tabular-nums"
        >
          {lines.map((line) => (
            <div
              key={line.key}
              className="invisible absolute inset-y-0 flex w-max items-center data-fit:visible only:visible"
            >
              {line.parts.map((item, i) => (
                <span key={item.text} className="inline-flex items-center">
                  {i > 0 && <span className="mx-1.25">·</span>}
                  <span
                    className={cn(
                      "inline-flex items-center gap-1",
                      item.failed && !status && "font-medium text-error-foreground",
                    )}
                  >
                    {line.key === "compact" && item.count ? (
                      <>
                        {item.failed ? (
                          <CircleAlertIcon className="size-3.5" />
                        ) : (
                          <NeedIcon className="size-3.5" />
                        )}
                        {item.count}
                      </>
                    ) : (
                      item.text
                    )}
                  </span>
                </span>
              ))}
            </div>
          ))}
        </div>
      </ThreadHoverCardTrigger>
    </li>
  );
}
