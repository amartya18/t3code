import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { userHomeThreadRef } from "@t3tools/client-runtime/state/home";
import {
  type EnvironmentId,
  type EnvironmentMachineKind,
  resolveEnvironmentMachineKind,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  HouseIcon,
  type LucideIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
  TriangleAlertIcon,
  UnplugIcon,
  UserRoundIcon,
} from "lucide-react";
import { m, type MessageResolver } from "../../i18n/messages";
import { cn } from "~/lib/utils";
import { useThreadShell } from "../../state/entities";
import {
  useEnvironment,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import {
  homeChildAttentionAtom,
  homeWorkspaceRootsAtom,
  isProjectInHomeFolder,
  userHomeAtom,
} from "../../state/home";
import { useUiStateStore } from "../../uiStateStore";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  hasUnseenCompletion,
  resolveSidebarThreadStatus,
  resolveThreadLastVisitedAt,
  type SidebarThreadStatus,
} from "../Sidebar.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { resolveHomeRowStatus } from "./SidebarHome.logic";

export function useHomeThreadKey() {
  const homeThreadRef = userHomeThreadRef(useAtomValue(userHomeAtom));
  return homeThreadRef === null ? null : scopedThreadKey(homeThreadRef);
}

/** Home's folder is not a project to scope the sidebar to. */
export function useProjectScopeWithoutHome<
  Lookups extends {
    readonly projectScopeItems: readonly { readonly value: string }[];
    readonly projectGroupByScopeKey: ReadonlyMap<
      string,
      {
        readonly memberProjects: readonly {
          readonly environmentId: EnvironmentId;
          readonly workspaceRoot: string;
        }[];
      }
    >;
  },
>(lookups: Lookups): Lookups {
  const homeWorkspaceRoots = useAtomValue(homeWorkspaceRootsAtom);
  return {
    ...lookups,
    projectScopeItems: lookups.projectScopeItems.filter(
      (item) =>
        !lookups.projectGroupByScopeKey
          .get(item.value)
          ?.memberProjects.some((member) => isProjectInHomeFolder(homeWorkspaceRoots, member)),
    ),
  };
}

export function SidebarHomeRow(props: {
  routeThreadKey: string | null;
  onActivate: (threadRef: ScopedThreadRef) => void;
}) {
  const userHome = useAtomValue(userHomeAtom);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environments = useEnvironmentIdentities();
  const homeThreadRef = userHomeThreadRef(userHome);
  if (homeThreadRef === null) return null;
  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  return (
    <SidebarHomeThreadRow
      threadRef={homeThreadRef}
      onAnotherEnvironment={homeThreadRef.environmentId !== primaryEnvironmentId}
      conflictLabels={
        userHome.kind === "conflict"
          ? userHome.hosts.map((host) => environmentLabelById.get(host.environmentId) ?? "Unknown")
          : null
      }
      isActive={props.routeThreadKey === scopedThreadKey(homeThreadRef)}
      onActivate={props.onActivate}
    />
  );
}

const HOME_ROW_STATUS: Record<
  Exclude<SidebarThreadStatus, "ready"> | "done",
  { readonly label: string; readonly Icon: LucideIcon; readonly className: string }
> = {
  preparing: {
    label: msg("Preparing", { $context: "thread status" }),
    Icon: CircleDashedIcon,
    className: "text-info-foreground",
  },
  working: {
    label: msg("Working", { $context: "thread status" }),
    Icon: CircleDashedIcon,
    className: "text-info-foreground",
  },
  waiting: {
    label: msg("Waiting", { $context: "thread status" }),
    Icon: CircleDotDashedIcon,
    className: "text-muted-foreground",
  },
  approval: {
    label: msg("Approval", { $context: "thread status" }),
    Icon: ShieldQuestionIcon,
    className: "text-warning-foreground",
  },
  input: {
    label: msg("Input", { $context: "thread status, waiting for user input" }),
    Icon: MessageCircleQuestionIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  request: {
    label: msg("Request", { $context: "thread status" }),
    Icon: UserRoundIcon,
    className: "text-guest-foreground",
  },
  limited: {
    label: msg("Limited", { $context: "thread status" }),
    Icon: CircleAlertIcon,
    className: "text-warning-foreground",
  },
  failed: {
    label: msg("Failed", { $context: "thread status" }),
    Icon: CircleAlertIcon,
    className: "text-error-foreground",
  },
  done: {
    label: msg("Done", { $context: "thread status" }),
    Icon: CircleCheckIcon,
    className: "text-success-foreground",
  },
};

/** Where the user's one Home runs, as seen from this client. */
type HomePlace =
  | { readonly kind: "here" }
  | {
      readonly kind: "elsewhere";
      readonly label: string;
      readonly machine: EnvironmentMachineKind;
      readonly reachable: boolean;
    }
  | { readonly kind: "conflict"; readonly labels: ReadonlyArray<string> };

const UNREACHABLE_PHASES = new Set(["offline", "reconnecting", "error", "unsupported"]);

/**
 * The fixed row for the current Home thread, above every other row. Home has
 * no project, settle, or pin affordances, so it only shows its status.
 */
function SidebarHomeThreadRow(props: {
  threadRef: ScopedThreadRef;
  onAnotherEnvironment: boolean;
  conflictLabels: ReadonlyArray<string> | null;
  isActive: boolean;
  onActivate: (threadRef: ScopedThreadRef) => void;
}) {
  const { isActive, onActivate, threadRef } = props;
  const gt = useGT();
  const thread = useThreadShell(threadRef);
  const environment = useEnvironment(threadRef.environmentId);
  const place: HomePlace =
    props.conflictLabels !== null
      ? { kind: "conflict", labels: props.conflictLabels }
      : props.onAnotherEnvironment
        ? {
            kind: "elsewhere",
            label: environment?.label ?? gt("another environment"),
            machine: resolveEnvironmentMachineKind(environment?.serverConfig ?? null),
            reachable: !UNREACHABLE_PHASES.has(environment?.connection.phase ?? "connected"),
          }
        : { kind: "here" };
  const localLastVisitedAt = useUiStateStore(
    (state) => state.threadLastVisitedAtById[scopedThreadKey(threadRef)],
  );
  const childAttention = useAtomValue(homeChildAttentionAtom);
  const status = resolveHomeRowStatus(
    thread === null ? "ready" : resolveSidebarThreadStatus(thread),
    childAttention,
  );
  const isUnread =
    thread !== null &&
    hasUnseenCompletion({
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt),
    });
  const topStatus =
    status !== "ready" ? HOME_ROW_STATUS[status] : isUnread ? HOME_ROW_STATUS.done : null;
  return (
    <SidebarHomeRowView
      place={place}
      topStatus={topStatus}
      isActive={isActive}
      onActivate={() => onActivate(threadRef)}
    />
  );
}

function HomeRowStatus(props: {
  place: HomePlace;
  topStatus: (typeof HOME_ROW_STATUS)[keyof typeof HOME_ROW_STATUS] | null;
}) {
  const { place, topStatus } = props;
  const m = useMessages();
  if (place.kind === "elsewhere" && !place.reachable) {
    return (
      <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground">
        <UnplugIcon aria-hidden className="size-4 shrink-0" />
        <T>
          <span>Offline</span>
        </T>
      </span>
    );
  }
  if (!topStatus) return null;
  return (
    <span
      className={cn(
        "ml-auto inline-flex shrink-0 items-center gap-1 text-xs font-medium",
        topStatus.className,
      )}
    >
      <topStatus.Icon aria-hidden className="size-4 shrink-0" />
      <span role="status">{m(topStatus.label)}</span>
    </span>
  );
}

function homePlaceLabel(place: HomePlace, resolve: MessageResolver = m) {
  return place.kind === "here"
    ? resolve(msg("This device"))
    : place.kind === "conflict"
      ? resolve(msg("On in {count} places"), { count: place.labels.length })
      : place.label;
}

function homePlaceDescription(place: HomePlace, resolve: MessageResolver = m) {
  return place.kind === "here"
    ? resolve(msg("Runs on this device"))
    : place.kind === "conflict"
      ? resolve(msg("Home is on in {count} places: {places}"), {
          count: place.labels.length,
          places: place.labels.join(", "),
        })
      : place.reachable
        ? resolve(msg("Runs on {environment}"), { environment: place.label })
        : resolve(msg("{environment} is offline"), { environment: place.label });
}

function HomePlaceLine(props: { place: HomePlace }) {
  const { place } = props;
  const messages = useMessages();
  return (
    <div
      className={cn(
        "mt-1 flex h-5 min-w-0 items-center gap-1.5 text-xs font-normal",
        place.kind === "conflict" ? "text-warning-foreground" : "text-secondary-label",
      )}
    >
      <span className="min-w-0 flex-1 truncate">{homePlaceLabel(place, messages)}</span>
      {place.kind === "here" ? null : (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                role="img"
                aria-label={homePlaceDescription(place, messages)}
                className={cn(
                  "inline-flex shrink-0 items-center",
                  place.kind === "elsewhere" && "text-sidebar-muted-foreground/70",
                )}
              />
            }
          >
            {place.kind === "conflict" ? (
              <TriangleAlertIcon aria-hidden className="size-3.5" />
            ) : (
              <EnvironmentMachineIcon aria-hidden kind={place.machine} className="size-3.5" />
            )}
          </TooltipTrigger>
          <TooltipPopup side="top">{homePlaceDescription(place, messages)}</TooltipPopup>
        </Tooltip>
      )}
    </div>
  );
}

function SidebarHomeRowView(props: {
  place: HomePlace;
  topStatus: (typeof HOME_ROW_STATUS)[keyof typeof HOME_ROW_STATUS] | null;
  isActive: boolean;
  onActivate: () => void;
}) {
  const { place, topStatus, isActive, onActivate } = props;
  const messages = useMessages();
  return (
    <li className="list-none">
      <div
        role="treeitem"
        tabIndex={-1}
        data-sidebar-row="home"
        aria-label={[
          "Home",
          homePlaceLabel(place, messages),
          topStatus && messages(topStatus.label),
        ]
          .filter((part) => part != null)
          .join(", ")}
        aria-current={isActive ? "page" : undefined}
        data-testid="sidebar-home-row"
        className={cn(
          "flex w-full cursor-pointer flex-col rounded-md px-(--sidebar-row-content-inset) py-(--sidebar-content-inset) text-left text-sm font-medium outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isActive
            ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
            : "text-sidebar-foreground hover:bg-sidebar-row-hover",
        )}
        onClick={onActivate}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          onActivate();
        }}
      >
        <div className="flex h-5 min-w-0 items-center gap-2.5">
          <HouseIcon aria-hidden className="size-4 shrink-0" />
          <span className="truncate">Home</span>
          <HomeRowStatus place={place} topStatus={topStatus} />
        </div>
        <HomePlaceLine place={place} />
      </div>
    </li>
  );
}
