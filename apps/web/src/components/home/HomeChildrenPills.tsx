import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  HomeChild,
  HomeChildren,
  HomeChildState,
} from "@t3tools/client-runtime/state/home-children";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  MessageCircleQuestionIcon,
  MinusIcon,
  ShieldQuestionIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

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
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type Panel = "threads" | "pull-requests";

const RECENT_SHOWN = 5;
const MINUTE_MS = 60_000;

function startOfMinute(iso: string) {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : new Date(ms - (ms % MINUTE_MS)).toISOString();
}

const STATUS_LOOK: Record<
  Exclude<HomeChildState, "needs-you"> | "approval" | "question",
  { readonly label: string; readonly Icon: LucideIcon; readonly className: string }
> = {
  approval: {
    label: msg("Approval", { $context: "thread status" }),
    Icon: ShieldQuestionIcon,
    className: "text-warning-foreground",
  },
  question: {
    label: msg("Question", { $context: "thread status, waiting for an answer" }),
    Icon: MessageCircleQuestionIcon,
    className: "text-warning-foreground",
  },
  running: {
    label: msg("Working", { $context: "thread status" }),
    Icon: CircleDashedIcon,
    className: "text-info-foreground",
  },
  done: {
    label: msg("Done", { $context: "thread status" }),
    Icon: CircleCheckIcon,
    className: "text-success-foreground",
  },
  failed: {
    label: msg("Failed", { $context: "thread status" }),
    Icon: CircleAlertIcon,
    className: "text-error-foreground",
  },
};

export function HomeChildrenPills() {
  const home = useAtomValue(homeChildrenAtom);
  const gt = useGT();
  const [panel, setPanel] = useState<Panel | null>(null);
  if (home.total === 0) return null;
  const needsYou = home.needsYou.length;
  const running = home.running.length;
  const pullRequests = home.openPullRequests.length;
  const toggle = (next: Panel) => setPanel((open) => (open === next ? null : next));
  const close = () => setPanel(null);
  return (
    <div className="mb-2 flex flex-col gap-2">
      {panel === "threads" ? <ThreadsPanel home={home} onClose={close} /> : null}
      {panel === "pull-requests" && pullRequests > 0 ? (
        <PullRequestsPanel home={home} onClose={close} />
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-1">
        {needsYou > 0 ? (
          <Button
            variant="warning-outline"
            size="sm-pill"
            aria-expanded={panel === "threads"}
            onClick={() => toggle("threads")}
          >
            <MessageCircleQuestionIcon aria-hidden />
            {gt("Needs you")}
            <span className="tabular-nums">{needsYou}</span>
          </Button>
        ) : null}
        <Button
          variant="outline"
          size="sm-pill"
          aria-expanded={panel === "threads"}
          data-pressed={panel === "threads" ? "" : undefined}
          onClick={() => toggle("threads")}
        >
          {running > 0 ? (
            <>
              <CircleDashedIcon aria-hidden className="text-info-foreground" />
              {gt("Working", { $context: "thread status" })}
              <span className="tabular-nums">{running}</span>
            </>
          ) : (
            gt("Threads")
          )}
        </Button>
        {pullRequests > 0 ? (
          <Button
            variant="outline"
            size="sm-pill"
            aria-expanded={panel === "pull-requests"}
            data-pressed={panel === "pull-requests" ? "" : undefined}
            onClick={() => toggle("pull-requests")}
          >
            <PullRequestGlyph.pullRequest aria-hidden />
            {gt("PRs", { $context: "pull requests" })}
            <span className="tabular-nums">{pullRequests}</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function PanelShell(props: { heading: string; onClose: () => void; children: ReactNode }) {
  const gt = useGT();
  return (
    <section
      aria-label={props.heading}
      className="flex max-h-80 flex-col rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-lg/5"
    >
      <div className="flex h-8 shrink-0 items-center px-2">
        <span className="text-sm text-muted-foreground">{props.heading}</span>
        <div className="ml-auto">
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt("Minimize")}
            onClick={props.onClose}
          >
            <MinusIcon aria-hidden />
          </Button>
        </div>
      </div>
      <div className="min-h-0 overflow-y-auto">{props.children}</div>
    </section>
  );
}

function ThreadsPanel(props: { home: HomeChildren; onClose: () => void }) {
  const { home } = props;
  const gt = useGT();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const [showAll, setShowAll] = useState(false);
  const recent = showAll ? home.recent : home.recent.slice(0, RECENT_SHOWN);
  const active = [...home.needsYou, ...home.running];
  return (
    <PanelShell
      heading={gt("{count, plural, one {{count} thread} other {{count} threads}}", {
        count: home.total,
      })}
      onClose={props.onClose}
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
  const label = environment?.label ?? gt("another environment");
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

function PullRequestsPanel(props: { home: HomeChildren; onClose: () => void }) {
  const gt = useGT();
  const openPrLink = useOpenPrLink();
  const pullRequests = props.home.openPullRequests;
  return (
    <PanelShell
      heading={gt("{count, plural, one {{count} open PR} other {{count} open PRs}}", {
        count: pullRequests.length,
      })}
      onClose={props.onClose}
    >
      {pullRequests.map((pullRequest) => (
        <a
          key={pullRequest.url}
          href={pullRequest.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => openPrLink(event, pullRequest.url)}
          className="flex h-8 min-w-0 items-center gap-2.5 rounded-md px-2 text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <OpenIcon
            aria-hidden
            className={cn("size-3.5 shrink-0", openPresentation.toneClassName)}
          />
          <span className="shrink-0 tabular-nums text-muted-foreground">#{pullRequest.number}</span>
          <span className="min-w-0 truncate">{pullRequest.title}</span>
        </a>
      ))}
    </PanelShell>
  );
}
