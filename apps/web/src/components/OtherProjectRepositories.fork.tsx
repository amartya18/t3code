import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import type { DraftOtherProjects } from "../otherProjectRepositories.fork";
import { ProjectFavicon } from "./ProjectFavicon";
import { Checkbox } from "./ui/checkbox";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

export function OtherProjectToggle(props: {
  readonly others: DraftOtherProjects | null;
  readonly project: EnvironmentProject | undefined;
}) {
  const gt = useGT();
  const { others, project } = props;
  if (!others || !project || !others.candidates.some((candidate) => candidate.id === project.id)) {
    return null;
  }
  const checked = others.chosen.includes(project.workspaceRoot);
  const label = checked
    ? gt`Remove worktree for ${{ name: project.title }}`
    : gt`Add worktree for ${{ name: project.title }}`;
  return (
    // Like the pin button: the row's own click switches the project, so this one must not reach it.
    <SharedTooltipTrigger
      label={label}
      render={
        <span
          className="ml-auto flex"
          onPointerDown={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.preventDefault()}
          onMouseUp={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            others.toggle(project.workspaceRoot);
          }}
        />
      }
    >
      <Checkbox checked={checked} tabIndex={-1} aria-label={label} />
    </SharedTooltipTrigger>
  );
}

export function OtherProjectFavicons(props: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly leading?: ReactNode;
  readonly className?: string;
}) {
  if (props.projects.length === 0) return props.leading ?? null;
  return (
    <span
      className={cn("flex shrink-0 items-center gap-0.5", props.leading === undefined && "ms-0.5")}
    >
      {props.leading}
      {props.projects.slice(0, 2).map((project) => (
        <ProjectFavicon
          key={project.id}
          project={project}
          className={props.className ?? "size-4"}
        />
      ))}
    </span>
  );
}
