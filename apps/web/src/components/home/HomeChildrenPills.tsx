import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  HomeChild,
  HomeChildren,
  HomeChildState,
} from "@t3tools/client-runtime/state/home-children";
import { resolveEnvironmentMachineKind, type ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, plural, part, type Msg } from "gt-react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  MessageCircleQuestionIcon,
  MinusIcon,
  ShieldQuestionIcon,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { cn } from "~/lib/utils";
import { useEnvironment } from "~/state/environments";
import { homeChildrenAtom } from "~/state/home";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatElapsedDurationLabel } from "~/timestampFormat";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { PULL_REQUEST_STATE_PRESENTATION, PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useHomeTexting } from "./homeTexting.fork";

type Panel = "threads" | "pull-requests";

const RECENT_SHOWN = 5;
const MINUTE_MS = 60_000;

function startOfMinute(iso: string) {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : new Date(ms - (ms % MINUTE_MS)).toISOString();
}

const STATUS_LOOK: Record<
  Exclude<HomeChildState, "needs-you"> | "approval" | "question",
  { readonly label: string | Msg; readonly Icon: LucideIcon; readonly className: string }
> = {
  approval: {
    label: msg({ context: "thread status" })`Approval`,
    Icon: ShieldQuestionIcon,
    className: "text-warning-foreground",
  },
  question: {
    label: msg({ context: "thread status, waiting for an answer" })`Question`,
    Icon: MessageCircleQuestionIcon,
    className: "text-warning-foreground",
  },
  running: {
    label: msg({ context: "thread status" })`Working`,
    Icon: CircleDashedIcon,
    className: "text-info-foreground",
  },
  done: {
    label: msg({ context: "thread status" })`Done`,
    Icon: CircleCheckIcon,
    className: "text-success-foreground",
  },
  failed: {
    label: msg({ context: "thread status" })`Failed`,
    Icon: CircleAlertIcon,
    className: "text-error-foreground",
  },
};

export function HomeChildrenPills(props: { threadRef: ScopedThreadRef }) {
  const home = useAtomValue(homeChildrenAtom(scopedThreadKey(props.threadRef)));
  const gt = useGT();
  const anchorRef = useRef<HTMLDivElement>(null);
  const texting = useHomeTexting(props.threadRef.environmentId, props.threadRef.threadId);
  if (home.total === 0 && !texting) return null;
  const needsYou = home.needsYou.length;
  const running = home.running.length;
  const pullRequests = home.openPullRequests.length;
  return (
    <Popover<Panel>>
      {({ payload }) => (
        <>
          <div ref={anchorRef} className="mb-2 flex min-w-0 flex-wrap items-center gap-1.5 px-1">
            {needsYou > 0 ? (
              <OpaqueBacking>
                <PopoverTrigger
                  payload="threads"
                  render={<Button variant="warning-outline" size="sm-pill" />}
                >
                  <MessageCircleQuestionIcon aria-hidden />
                  {texting ? (
                    gt`${plural({ count: needsYou }, { one: part`${{ count: needsYou }} needs you`, other: part`${{ count: needsYou }} need you` })}`
                  ) : (
                    <>
                      {gt`Needs you`}
                      <span className="tabular-nums">{needsYou}</span>
                    </>
                  )}
                </PopoverTrigger>
              </OpaqueBacking>
            ) : texting ? (
              <OpaqueBacking>
                <span className="flex h-8 items-center px-2.5 text-base text-muted-foreground sm:h-7 sm:text-sm">
                  {gt`Nothing needs you`}
                </span>
              </OpaqueBacking>
            ) : null}
            {texting ? null : (
              <>
                <OpaqueBacking>
                  <PopoverTrigger
                    payload="threads"
                    render={<Button variant="outline" size="sm-pill" />}
                  >
                    {running > 0 ? (
                      <>
                        <CircleDashedIcon aria-hidden className="text-info-foreground" />
                        {gt({ context: "thread status" })`Working`}
                        <span className="tabular-nums">{running}</span>
                      </>
                    ) : (
                      gt`Threads`
                    )}
                  </PopoverTrigger>
                </OpaqueBacking>
                {pullRequests > 0 ? (
                  <OpaqueBacking>
                    <PopoverTrigger
                      payload="pull-requests"
                      render={<Button variant="outline" size="sm-pill" />}
                    >
                      <PullRequestGlyph.pullRequest aria-hidden />
                      {gt({ context: "pull requests" })`PRs`}
                      <span className="tabular-nums">{pullRequests}</span>
                    </PopoverTrigger>
                  </OpaqueBacking>
                ) : null}
              </>
            )}
          </div>
          <PopoverPopup
            anchor={anchorRef}
            side="top"
            align="start"
            sideOffset={8}
            collisionAvoidance={{ side: "none" }}
            padding="none"
            className="w-(--anchor-width)"
          >
            {payload === "pull-requests" ? (
              <PullRequestsPanel home={home} threadRef={props.threadRef} />
            ) : (
              <ThreadsPanel home={home} />
            )}
          </PopoverPopup>
        </>
      )}
    </Popover>
  );
}

function OpaqueBacking(props: { children: ReactNode }) {
  return <span className="flex rounded-full bg-background">{props.children}</span>;
}

function PanelShell(props: { heading: string; children: ReactNode }) {
  const gt = useGT();
  return (
    <section
      aria-label={props.heading}
      className="flex max-h-[min(20rem,var(--available-height))] flex-col p-1.5"
    >
      <div className="flex h-8 shrink-0 items-center px-2">
        <span className="text-sm text-muted-foreground">{props.heading}</span>
        <div className="ml-auto">
          <PopoverClose
            aria-label={gt`Minimize`}
            render={<Button variant="ghost-muted" size="icon-xs" />}
          >
            <MinusIcon aria-hidden />
          </PopoverClose>
        </div>
      </div>
      <div className="min-h-0 overflow-y-auto">{props.children}</div>
    </section>
  );
}

function ThreadsPanel(props: { home: HomeChildren }) {
  const { home } = props;
  const gt = useGT();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const [showAll, setShowAll] = useState(false);
  const recent = showAll ? home.recent : home.recent.slice(0, RECENT_SHOWN);
  const active = [...home.needsYou, ...home.running];
  return (
    <PanelShell
      heading={gt`${plural({ count: home.total }, { one: part`${{ count: home.total }} thread`, other: part`${{ count: home.total }} threads` })}`}
    >
      {active.map((child) => (
        <ChildRow key={scopedThreadKey(child.ref)} child={child} now={now} />
      ))}
      {recent.length > 0 ? (
        <>
          <div className="px-2 pt-3 pb-1 text-sm text-muted-foreground">
            <T>Recent</T>
          </div>
          {recent.map((child) => (
            <ChildRow key={scopedThreadKey(child.ref)} child={child} now={now} />
          ))}
        </>
      ) : null}
      {!showAll && home.recent.length > RECENT_SHOWN ? (
        <Button variant="ghost-muted" size="xs" onClick={() => setShowAll(true)}>
          <T>More</T>
        </Button>
      ) : null}
    </PanelShell>
  );
}

function ChildRow(props: { child: HomeChild; now: number }) {
  const { child, now } = props;
  const messages = useMessages();
  const navigate = useNavigate();
  const needsYou = child.state === "needs-you";
  const look = STATUS_LOOK[child.need ?? (child.state === "needs-you" ? "question" : child.state)];
  return (
    <button
      type="button"
      onClick={() =>
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(child.ref),
        })
      }
      className={cn(
        "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        needsYou ? "bg-warning/12 hover:bg-warning/18" : "hover:bg-accent",
      )}
    >
      <look.Icon
        role="img"
        aria-label={messages(look.label)}
        className={cn("size-3.5 shrink-0", look.className)}
      />
      <span className={cn("min-w-0 truncate", needsYou && "font-medium")}>{child.title}</span>
      {child.remote ? <RemoteMachine environmentId={child.ref.environmentId} /> : null}
      <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
        {formatElapsedDurationLabel(startOfMinute(child.since), now, messages)}
      </span>
    </button>
  );
}

function RemoteMachine(props: { environmentId: HomeChild["ref"]["environmentId"] }) {
  const gt = useGT();
  const environment = useEnvironment(props.environmentId);
  const label = environment?.label ?? gt`another environment`;
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={label}
          className="inline-flex shrink-0 items-center text-muted-foreground"
        />
      }
      label={label}
    >
      <EnvironmentMachineIcon
        aria-hidden
        kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
        className="size-3.5"
      />
    </SharedTooltipTrigger>
  );
}

const openPresentation = PULL_REQUEST_STATE_PRESENTATION.open;
const OpenIcon = openPresentation.Icon;

function PullRequestsPanel(props: { home: HomeChildren; threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const openPrLink = useOpenPrLink(props.threadRef);
  const pullRequests = props.home.openPullRequests;
  return (
    <PanelShell
      heading={gt`${plural({ count: pullRequests.length }, { one: part`${{ count: pullRequests.length }} open PR`, other: part`${{ count: pullRequests.length }} open PRs` })}`}
    >
      {pullRequests.map((pullRequest) => (
        <PopoverClose
          key={pullRequest.url}
          nativeButton={false}
          onClick={(event) => openPrLink(event, pullRequest.url)}
          render={
            <a
              href={pullRequest.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex h-8 min-w-0 items-center gap-2.5 rounded-md px-2 text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          <OpenIcon
            aria-hidden
            className={cn("size-3.5 shrink-0", openPresentation.toneClassName)}
          />
          <span className="shrink-0 tabular-nums text-muted-foreground">#{pullRequest.number}</span>
          <span className="min-w-0 truncate">{pullRequest.title}</span>
        </PopoverClose>
      ))}
    </PanelShell>
  );
}
