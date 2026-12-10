import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { FolderPlusIcon } from "lucide-react";
import { part, plural, T, useGT } from "gt-react";
import { Fragment, memo, useState } from "react";

import type { DraftId } from "../composerDraftStore";
import { useWorktreeRepositoryChoices } from "../hooks/useWorktreeRepositoryChoices";
import {
  chooseOtherProjectRepositories,
  useOtherProjectRepositories,
} from "../otherProjectRepositories.fork";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { ComposerControl } from "./chat/ComposerControl";
import { useComposerMenuProps } from "./chat/composerEventScope";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSearchInput,
  MenuTrigger,
} from "./ui/menu";

const FILTER_ABOVE_CHOICES = 8;

export const OtherProjectRepositories = memo(function OtherProjectRepositories(props: {
  project: EnvironmentProject;
  draftId: DraftId;
}) {
  const other = useOtherProjectRepositories(props.project, props.draftId);
  const { choices } = useWorktreeRepositoryChoices(props.project);
  const composerFloatingLayerProps = useComposerMenuProps();
  const [filter, setFilter] = useState("");
  const gt = useGT();

  // Until the project's own folders are known, a send cannot add to its default.
  if (other === null || choices === null) return null;

  const { candidates, chosen } = other;
  const selected = new Set(chosen);
  const toggle = (root: string, next: boolean) =>
    chooseOtherProjectRepositories(
      props.draftId,
      candidates.flatMap((candidate) =>
        (candidate.workspaceRoot === root ? next : selected.has(candidate.workspaceRoot))
          ? [candidate.workspaceRoot]
          : [],
      ),
    );
  const normalizedFilter = filter.trim().toLowerCase();
  const visible =
    normalizedFilter === ""
      ? candidates
      : candidates.filter((candidate) => candidate.title.toLowerCase().includes(normalizedFilter));
  const filterable = candidates.length > FILTER_ABOVE_CHOICES;
  const Items = filterable ? MenuPrimitive.List : Fragment;
  const label =
    chosen.length === 0
      ? gt`Other projects`
      : gt`${plural(
          { count: chosen.length },
          {
            one: part`${{ count: chosen.length }} other project`,
            other: part`${{ count: chosen.length }} other projects`,
          },
        )}`;

  const menu = (
    <Menu
      onOpenChange={(open) => {
        if (!open) setFilter("");
      }}
    >
      <MenuTrigger
        render={<ComposerControl size="xs" />}
        className="min-w-0 flex-initial justify-start"
        aria-label={gt`Other projects in the new worktree: ${{ selection: label }}`}
        data-composer-context-control
      >
        <FolderPlusIcon className="size-3 shrink-0" aria-hidden />
        <ComposerContextLabel>{label}</ComposerContextLabel>
      </MenuTrigger>
      <MenuPopup align="start" side="top" {...composerFloatingLayerProps}>
        {filterable ? (
          <MenuSearchInput
            autoFocus
            render={<MenuPrimitive.Input />}
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
            placeholder={gt`Filter projects`}
            aria-label={gt`Filter projects`}
          />
        ) : null}
        <Items>
          <MenuGroup>
            <MenuGroupLabel>
              <T>Other projects, each with a worktree on the thread's branch</T>
            </MenuGroupLabel>
            {visible.length === 0 ? (
              <MenuItem disabled>
                <T>No projects match</T>
              </MenuItem>
            ) : null}
            {visible.map((candidate) => (
              <MenuCheckboxItem
                key={candidate.id}
                checked={selected.has(candidate.workspaceRoot)}
                closeOnClick={false}
                onCheckedChange={(next) => toggle(candidate.workspaceRoot, next)}
              >
                <MenuItemLabel>{candidate.title}</MenuItemLabel>
              </MenuCheckboxItem>
            ))}
          </MenuGroup>
        </Items>
      </MenuPopup>
    </Menu>
  );
  return filterable ? (
    <MenuPrimitive.FilterProvider filter={null}>{menu}</MenuPrimitive.FilterProvider>
  ) : (
    menu
  );
});
