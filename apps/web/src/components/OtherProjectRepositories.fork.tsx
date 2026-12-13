import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react";
import { CheckIcon, PlusIcon, SquarePenIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { cn } from "~/lib/utils";
import type { DraftOtherProjects } from "../otherProjectRepositories.fork";
import { ProjectFavicon } from "./ProjectFavicon";
import { Button } from "./ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuTrigger,
} from "./ui/menu";
import { MiddleTruncate } from "./ui/middle-truncate";

export function OtherProjectToggle(props: {
  readonly others: DraftOtherProjects | null;
  readonly project: EnvironmentProject | undefined;
}) {
  const gt = useGT();
  const { others, project } = props;
  if (!others || !project || !others.candidates.some((candidate) => candidate.id === project.id)) {
    return null;
  }
  const added = others.chosen.includes(project.workspaceRoot);
  const label = added
    ? gt`Remove worktree for ${{ name: project.title }}`
    : gt`Add worktree for ${{ name: project.title }}`;
  return (
    <span
      className={cn(
        "group/worktree ml-auto flex",
        !added && "opacity-0 pointer-coarse:opacity-100 in-data-highlighted:opacity-100",
      )}
    >
      <Button
        size="icon-xs"
        variant={added ? "ghost" : "ghost-muted"}
        tabIndex={-1}
        aria-label={label}
        aria-pressed={added}
        title={label}
        // The enclosing menu item switches project on pointer and mouse events, not only click.
        onPointerDown={(event) => event.stopPropagation()}
        onPointerUp={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.preventDefault()}
        onMouseUp={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          others.toggle(project.workspaceRoot);
        }}
      >
        {added ? (
          <>
            <CheckIcon className="size-3.5 group-hover/worktree:hidden" />
            <XIcon className="hidden size-3.5 group-hover/worktree:block" />
          </>
        ) : (
          <PlusIcon className="size-3.5" />
        )}
      </Button>
    </span>
  );
}

const STACK_RING_PX = 1;
const STACK_SIZE = {
  md: { px: 16, overlapPx: 4, className: "size-4" },
  sm: { px: 14, overlapPx: 3.5, className: "size-3.5" },
};

// Cuts a ring out of each icon under the next one, so the gap shows any row background behind.
function ringMask({ px, overlapPx }: { px: number; overlapPx: number }) {
  const left = px - overlapPx - STACK_RING_PX;
  const radius = px / 4 + STACK_RING_PX;
  const top = -STACK_RING_PX;
  const height = px + 2 * STACK_RING_PX;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${px} ${px}'><path fill-rule='evenodd' d='M0 0h${px}v${px}H0z M${left} ${top + radius}a${radius} ${radius} 0 0 1 ${radius} -${radius}h${px}v${height}h-${px}a${radius} ${radius} 0 0 1 -${radius} -${radius}z'/></svg>`;
  return {
    maskImage: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`,
    maskSize: "100% 100%",
  };
}
const RING_MASK = { md: ringMask(STACK_SIZE.md), sm: ringMask(STACK_SIZE.sm) };

export function OtherProjectsCount(props: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly leading?: ReactNode;
  readonly size?: keyof typeof STACK_SIZE;
}) {
  const [shown, ...hidden] = props.projects;
  if (shown === undefined) return props.leading ?? null;
  const size = props.size ?? "md";
  const ring = RING_MASK[size];
  const overlap = { marginInlineStart: `-${STACK_SIZE[size].overlapPx / 16}rem` };
  return (
    <span className="flex shrink-0 items-center">
      {props.leading ? (
        <span className="flex shrink-0" style={ring}>
          {props.leading}
        </span>
      ) : null}
      <span
        className="flex shrink-0"
        style={{ ...(props.leading ? overlap : {}), ...(hidden.length > 0 ? ring : {}) }}
      >
        <ProjectFavicon project={shown} className={STACK_SIZE[size].className} />
      </span>
      {hidden.length > 0 ? (
        <span
          style={overlap}
          className={cn(
            STACK_SIZE[size].className,
            "flex shrink-0 items-center justify-center rounded-sm bg-accent font-medium text-4xs text-muted-foreground tabular-nums leading-none",
          )}
        >
          +{hidden.length}
        </span>
      ) : null}
    </span>
  );
}

export function ThreadRepositoriesMenu(props: {
  readonly project: EnvironmentProject;
  readonly projectName: string;
  readonly others: {
    readonly projects: ReadonlyArray<EnvironmentProject>;
    readonly title: string | null;
  };
  readonly canStartThread: boolean;
}) {
  const gt = useGT();
  const handleNewThread = useNewThreadHandler();
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            aria-label={props.others.title ?? undefined}
            className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:text-foreground"
          />
        }
      >
        <OtherProjectsCount
          leading={<ProjectFavicon project={props.project} className="size-3.5" />}
          projects={props.others.projects}
          size="sm"
        />
        <MiddleTruncate
          data-slot="workspace-breadcrumb-text"
          value={props.projectName}
          showTitle={false}
          variant="cap-aligned"
        />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuGroup>
          <MenuGroupLabel>{gt`Repositories in this thread`}</MenuGroupLabel>
          {[props.project, ...props.others.projects].map((project) => (
            <MenuItem
              key={project.id}
              disabled={!props.canStartThread}
              onClick={() =>
                void handleNewThread(scopeProjectRef(project.environmentId, project.id))
              }
            >
              <ProjectFavicon project={project} className="size-4" />
              <MenuItemLabel>{project.title}</MenuItemLabel>
              {props.canStartThread ? (
                <span className="ms-auto flex shrink-0 ps-4 opacity-0 in-data-highlighted:opacity-100 pointer-coarse:opacity-100">
                  <SquarePenIcon
                    role="img"
                    aria-label={gt`New thread`}
                    className="size-3.5 text-muted-foreground"
                  />
                </span>
              ) : null}
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
