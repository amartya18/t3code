import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react";

import type { DraftOtherProjects } from "../otherProjectRepositories.fork";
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
