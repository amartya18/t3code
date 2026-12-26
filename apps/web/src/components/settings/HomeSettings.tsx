import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  homeEnvironments,
  homeSetupInput,
  type HomeHost,
} from "@t3tools/client-runtime/state/home";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { resolveEnvironmentMachineKind, type ServerProvider } from "@t3tools/contracts/server";
import { createModelSelection, modelSelectionsEqual } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, msg, useGT, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { type MouseEvent, useState } from "react";

import { useOpenInPreferredEditor } from "../../editorPreferences";
import { cn } from "../../lib/utils";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { m } from "../../i18n/messages";
import {
  getCustomModelOptionsByInstance,
  resolveAppModelSelectionForInstance,
} from "../../modelSelection";
import {
  deriveProviderInstanceEntries,
  isProviderInstancePickerReady,
  providerInstanceEntriesFor,
} from "../../providerInstances";
import { useThreadShell } from "../../state/entities";
import {
  type EnvironmentPresentation,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { homeEnvironment, homesAtom } from "../../state/home";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuItemDetail, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const HOME_DESCRIPTION = msg(
  "Home works across your projects and linked environments. It can answer questions and approve requests for you.",
);

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

export function HomeSettings() {
  const gt = useGT();
  const messages = useMessages();
  const searchableSetting = useSearchableSetting();
  const homes = useAtomValue(homesAtom);
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const blocks = homeEnvironments(environments, homes).toSorted(
    (left, right) =>
      Number(right.environmentId === primaryEnvironmentId) -
      Number(left.environmentId === primaryEnvironmentId),
  );
  const homeOn = (environmentId: EnvironmentId) =>
    homes.find((home) => home.environmentId === environmentId) ?? null;
  const [only] = blocks;
  const onlyHome = only === undefined ? null : homeOn(only.environmentId);
  return (
    <SettingsPageContainer>
      <SettingsSection title="Home">
        {only === undefined ? (
          <SettingsRow
            {...searchableSetting("home")}
            description={messages(HOME_DESCRIPTION)}
            control={
              <span className="text-sm text-muted-foreground">
                {gt`No environment can run Home.`}
              </span>
            }
          />
        ) : blocks.length === 1 && onlyHome !== null ? (
          <HomeAloneRows key={only.environmentId} environment={only} home={onlyHome} />
        ) : (
          <HomeList environments={blocks} homeOn={homeOn} />
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}

/** A click on the row itself, not on a button inside it or a popup it renders through a portal. */
function isRowClick(event: MouseEvent<HTMLElement>) {
  const target = event.target;
  return (
    target instanceof Element &&
    event.currentTarget.contains(target) &&
    target.closest("button") === null
  );
}

function HomeList(props: {
  environments: ReadonlyArray<EnvironmentPresentation>;
  homeOn: (environmentId: EnvironmentId) => HomeHost | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const searchableSetting = useSearchableSetting();
  const { environments, homeOn } = props;
  const [expanded, setExpanded] = useState<EnvironmentId | null | undefined>(undefined);
  const [draft, setDraft] = useState<EnvironmentId | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const added = environments.flatMap((environment) => {
    const home = homeOn(environment.environmentId);
    return home === null ? [] : [{ environment, home }];
  });
  const missing = environments.filter((environment) => homeOn(environment.environmentId) === null);
  const draftEnvironment =
    missing.find((environment) => environment.environmentId === draft) ?? null;
  const open =
    expanded === undefined
      ? added.length === 1
        ? added[0]!.environment.environmentId
        : null
      : expanded;
  const addControl =
    draftEnvironment !== null || missing.length === 0 ? null : (
      <AddHomeButton
        missing={missing}
        variant={added.length === 0 ? "default" : "outline"}
        menuOpen={menuOpen}
        onMenuOpenChange={setMenuOpen}
        onPick={setDraft}
      />
    );
  const draftRow =
    draftEnvironment === null ? null : (
      <HomeAddRow
        key={draftEnvironment.environmentId}
        environment={draftEnvironment}
        onCancel={() => setDraft(null)}
      />
    );

  if (added.length === 0) {
    return (
      <>
        <SettingsRow
          {...searchableSetting("home")}
          description={messages(HOME_DESCRIPTION)}
          control={addControl}
        />
        {draftRow}
      </>
    );
  }
  return (
    <>
      <SettingsRow {...searchableSetting("home")} description={messages(HOME_DESCRIPTION)} />
      {added.map(({ environment, home }) => (
        <HomeEnvironmentRows
          key={environment.environmentId}
          environment={environment}
          home={home}
          open={open === environment.environmentId}
          onToggle={() =>
            setExpanded(open === environment.environmentId ? null : environment.environmentId)
          }
        />
      ))}
      {draftRow}
      {addControl === null ? null : (
        <SettingsRow
          title={gt`Add Home`}
          description={gt`Run Home on another environment.`}
          className="cursor-pointer hover:bg-accent/50"
          onClick={(event) => {
            if (isRowClick(event)) setMenuOpen(true);
          }}
          control={addControl}
        />
      )}
    </>
  );
}

function AddHomeButton(props: {
  missing: ReadonlyArray<EnvironmentPresentation>;
  variant: "default" | "outline";
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  onPick: (environmentId: EnvironmentId) => void;
}) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { missing, variant, onPick } = props;
  return (
    <Menu open={props.menuOpen} onOpenChange={props.onMenuOpenChange}>
      <MenuTrigger render={<Button size="sm" variant={variant} />}>
        <T>Add Home</T>
      </MenuTrigger>
      <MenuPopup align="end">
        {missing.map((environment) => (
          <MenuItem
            key={environment.environmentId}
            onClick={() => onPick(environment.environmentId)}
          >
            <EnvironmentMachineIcon
              aria-hidden
              kind={resolveEnvironmentMachineKind(environment.serverConfig ?? null)}
            />
            <MenuItemLabel>{environment.label}</MenuItemLabel>
            {environment.environmentId === primaryEnvironmentId ? (
              <MenuItemDetail>
                <T>This device</T>
              </MenuItemDetail>
            ) : null}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function EnvironmentTitle({ environment }: { environment: EnvironmentPresentation }) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  return (
    <span className="flex min-w-0 items-center gap-2">
      <EnvironmentMachineIcon
        aria-hidden
        kind={resolveEnvironmentMachineKind(environment.serverConfig ?? null)}
        className="size-4 shrink-0 text-muted-foreground"
      />
      <span className="truncate">{environment.label}</span>
      {environment.environmentId === primaryEnvironmentId ? (
        <span className="shrink-0 font-normal text-muted-foreground">
          <T>This device</T>
        </span>
      ) : environment.connection.phase === "connected" ? null : (
        <span className="shrink-0 font-normal text-muted-foreground">
          <T>Offline</T>
        </span>
      )}
    </span>
  );
}

function HomeEnvironmentRows(props: {
  environment: EnvironmentPresentation;
  home: HomeHost;
  open: boolean;
  onToggle: () => void;
}) {
  const { environment, home, open, onToggle } = props;
  const modelLabel = useHomeModelLabel(home);
  return (
    <>
      <SettingsRow
        role="button"
        tabIndex={0}
        aria-expanded={open}
        className={cn("cursor-pointer", open ? "bg-accent" : "hover:bg-accent/50")}
        onClick={(event) => {
          if (isRowClick(event)) onToggle();
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          onToggle();
        }}
        title={<EnvironmentTitle environment={environment} />}
        description={modelLabel === null ? null : <span className="block ps-6">{modelLabel}</span>}
        control={
          <>
            {open ? <OpenHomeButton home={home} /> : null}
            <ChevronDownIcon
              aria-hidden
              className={cn("size-4 text-muted-foreground", open && "rotate-180")}
            />
          </>
        }
      />
      {open ? (
        <div className="divide-y divide-border/50 bg-accent [&>[data-slot=settings-row]]:rounded-none [&>[data-slot=settings-row]]:ps-9 sm:[&>[data-slot=settings-row]]:ps-10">
          <HomeOnRows home={home} environment={environment} />
        </div>
      ) : null}
    </>
  );
}

function HomeAloneRows(props: { environment: EnvironmentPresentation; home: HomeHost }) {
  const gt = useGT();
  const messages = useMessages();
  const searchableSetting = useSearchableSetting();
  const { environment, home } = props;
  const modelLabel = useHomeModelLabel(home);
  return (
    <>
      <SettingsRow
        {...searchableSetting("home")}
        description={messages(HOME_DESCRIPTION)}
        control={<OpenHomeButton home={home} />}
      />
      <SettingsRow
        title={gt`Runs on`}
        description={gt`The environment that hosts Home. Keep it running so Home stays reachable.`}
        control={<span className="text-sm text-muted-foreground">{environment.label}</span>}
      />
      {modelLabel === null ? null : (
        <SettingsRow
          title={gt`Model`}
          control={<span className="text-sm text-muted-foreground">{modelLabel}</span>}
        />
      )}
      <HomeOnRows home={home} environment={environment} />
    </>
  );
}

function OpenHomeButton({ home }: { home: HomeHost }) {
  const navigateToThread = useNavigateToThread();
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => void navigateToThread(home.environmentId, home.threadId)}
    >
      <T>Open Home</T>
    </Button>
  );
}

function reportHomeFailure(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : m(msg("An error occurred.")),
  });
}

function useNavigateToThread() {
  const navigate = useNavigate();
  return (environmentId: EnvironmentId, threadId: ThreadId) =>
    navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
}

/** The model Home starts with on an environment: the user's pick, else that environment's default. */
function useHomeModel(
  environmentId: EnvironmentId,
  initial?: ModelSelection | null,
  disabled = false,
) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_PROVIDERS;
  const [picked, setPicked] = useState<ModelSelection | null>(null);
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const usable = (instanceId: string) =>
    entries.some(
      (entry) => entry.instanceId === instanceId && isProviderInstancePickerReady(entry),
    );
  const fallbackEntry = entries.find(isProviderInstancePickerReady);
  const fallbackModel = fallbackEntry
    ? resolveAppModelSelectionForInstance(fallbackEntry.instanceId, settings, providers, null)
    : null;
  const fallback =
    settings.defaultModelSelection && usable(settings.defaultModelSelection.instanceId)
      ? settings.defaultModelSelection
      : fallbackEntry && fallbackModel
        ? createModelSelection(fallbackEntry.instanceId, fallbackModel)
        : null;
  const selection = picked ?? initial ?? fallback;
  const picker =
    selection === null ? (
      <span className="text-sm text-muted-foreground">{gt`No providers available.`}</span>
    ) : (
      <ProviderModelPicker
        environmentId={environmentId}
        disabled={disabled}
        activeInstanceId={selection.instanceId}
        model={selection.model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={getCustomModelOptionsByInstance(
          settings,
          providers,
          selection.instanceId,
          selection.model,
        )}
        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
        onInstanceModelChange={(instanceId, model) =>
          setPicked(createModelSelection(instanceId, model))
        }
      />
    );
  return { selection, picker, picked, setPicked };
}

function HomeAddRow(props: { environment: EnvironmentPresentation; onCancel: () => void }) {
  const gt = useGT();
  const { environment, onCancel } = props;
  const { environmentId } = environment;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const allowed = useAtomValue(homeEnvironment.enable.permissionAtom(environmentId));
  const [pending, setPending] = useState(false);
  const [paired, setPaired] = useState(true);
  const { selection, picker } = useHomeModel(environmentId, null, pending || !allowed);
  const orchestrator = useHomeModel(environmentId, selection, pending || !allowed);
  const input =
    config && homeSetupInput(config, selection, paired ? (orchestrator.picked ?? undefined) : null);
  const restoring = input?.modelSelection === null;
  const enable = useAtomCommand(homeEnvironment.enable, { reportFailure: false });
  const navigateToThread = useNavigateToThread();
  const add = async () => {
    if (!input || pending) return;
    setPending(true);
    const result = await enable({ environmentId, input });
    setPending(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        reportHomeFailure(m(msg("Could not add Home")), squashAtomCommandFailure(result));
      }
      return;
    }
    onCancel();
    await navigateToThread(environmentId, result.value.threadId);
  };

  return (
    <>
      <SettingsRow
        title={<EnvironmentTitle environment={environment} />}
        description={
          restoring
            ? gt`Restore Home with its previous models and history.`
            : gt`Home always runs in full access. Choose a model you trust with that.`
        }
        control={restoring ? null : picker}
      />
      {!restoring && config?.homeOrchestratorSetup ? (
        <SettingsRow
          title={gt`Orchestrator`}
          description={gt`Chat with Main while the Orchestrator manages your tasks. Turn this off to use one agent.`}
          control={
            <div className="flex items-center gap-3">
              {paired ? orchestrator.picker : null}
              <Switch
                aria-label={gt`Orchestrator`}
                checked={paired}
                disabled={pending || !allowed}
                onCheckedChange={setPaired}
              />
            </div>
          }
        />
      ) : null}
      <SettingsRow
        title={null}
        description={
          !allowed
            ? gt`You don’t have permission to manage Home.`
            : config?.homeOrchestratorSetup
              ? null
              : gt`Update the server to set up both agents together.`
        }
        control={
          <>
            <Button size="sm" variant="ghost" disabled={pending} onClick={onCancel}>
              <T>Cancel</T>
            </Button>
            <Button size="sm" disabled={pending || !allowed || !input} onClick={() => void add()}>
              {restoring ? gt`Restore Home` : gt`Add Home`}
            </Button>
          </>
        }
      />
    </>
  );
}

function OrchestratorRow({
  home,
  pending,
  setPending,
}: {
  home: HomeHost;
  pending: boolean;
  setPending: (pending: boolean) => void;
}) {
  const gt = useGT();
  const { environmentId, orchestratorThreadId } = home;
  const on = orchestratorThreadId !== null;
  const thread = useThreadShell(
    scopeThreadRef(environmentId, orchestratorThreadId ?? home.threadId),
  );
  const current = thread?.modelSelection;
  const { selection, picker, picked, setPicked } = useHomeModel(environmentId, current, pending);
  const setOrchestrator = useAtomCommand(homeEnvironment.setOrchestrator, { reportFailure: false });
  const navigateToThread = useNavigateToThread();
  const changed = picked && current && !modelSelectionsEqual(picked, current);

  const change = async (modelSelection: ModelSelection | null) => {
    if (pending) return;
    setPending(true);
    const result = await setOrchestrator({
      environmentId,
      input: { modelSelection, expectedThreadId: orchestratorThreadId },
    });
    setPending(false);
    if (result._tag === "Success") setPicked(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportHomeFailure(
        m(msg("Could not change the Orchestrator")),
        squashAtomCommandFailure(result),
      );
    }
  };

  return (
    <SettingsRow
      title={on ? gt`Orchestrator · On` : gt`Orchestrator · Off`}
      description={gt`Turning the Orchestrator on or off resets Home’s context. Chat history and watches stay.`}
      control={
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {current ? picker : null}
          {on ? (
            <>
              {changed ? (
                <Button
                  size="sm"
                  disabled={pending}
                  onClick={() => void change(picked)}
                >{gt`Save model`}</Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                onClick={() => void navigateToThread(environmentId, orchestratorThreadId)}
              >
                {gt({ context: "verb, opens the Orchestrator's thread" })`Open`}
              </Button>
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={pending}
                onClick={() => void change(null)}
              >
                <T>Turn off</T>
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              disabled={pending || !current || !selection}
              onClick={() => void change(selection)}
            >
              <T>Turn on</T>
            </Button>
          )}
        </div>
      }
    />
  );
}

function useHomeModelLabel(home: HomeHost) {
  const thread = useThreadShell(scopeThreadRef(home.environmentId, home.threadId));
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(home.environmentId)) ?? EMPTY_PROVIDERS;
  const modelSelection = thread?.modelSelection ?? null;
  if (modelSelection === null) return null;
  const modelEntry = deriveProviderInstanceEntries(providers).find(
    (entry) => entry.instanceId === modelSelection.instanceId,
  );
  const model = modelEntry?.models.find((option) => option.slug === modelSelection.model);
  return model ? getTriggerDisplayModelName(model, modelEntry?.driverKind) : modelSelection.model;
}

function HomeOnRows(props: { home: HomeHost; environment: EnvironmentPresentation }) {
  const gt = useGT();
  const { environment } = props;
  return environment.connection.phase === "connected" ? (
    <HomeActionRows home={props.home} environment={environment} />
  ) : (
    <SettingsRow
      title={gt`${{ environment: environment.label }} is offline. Reconnect to manage this Home.`}
    />
  );
}

function HomeActionRows(props: { home: HomeHost; environment: EnvironmentPresentation }) {
  const gt = useGT();
  const { environmentId } = props.home;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const allowed = useAtomValue(homeEnvironment.setOrchestrator.permissionAtom(environmentId));
  const startFresh = useAtomCommand(homeEnvironment.startFresh, { reportFailure: false });
  const disable = useAtomCommand(homeEnvironment.disable, { reportFailure: false });
  const openInEditor = useOpenInPreferredEditor(environmentId, config?.availableEditors ?? []);
  const navigateToThread = useNavigateToThread();
  const [pending, setPending] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  const homeWorkspaceRoot = config?.homeWorkspaceRoot ?? null;
  const instructionsPath =
    homeWorkspaceRoot === null
      ? null
      : `${homeWorkspaceRoot.replace(/[\\/]+$/, "")}${
          homeWorkspaceRoot.includes("\\") && !homeWorkspaceRoot.includes("/") ? "\\" : "/"
        }AGENTS.md`;

  const runStartFresh = async () => {
    setPending(true);
    const result = await startFresh({ environmentId, input: {} });
    setPending(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        reportHomeFailure(m(msg("Could not start a fresh Home")), squashAtomCommandFailure(result));
      }
      return;
    }
    await navigateToThread(environmentId, result.value.threadId);
  };

  const remove = async () => {
    setConfirmingRemove(false);
    setPending(true);
    const result = await disable({ environmentId, input: {} });
    setPending(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportHomeFailure(m(msg("Could not remove Home")), squashAtomCommandFailure(result));
    }
  };

  const editInstructions = async () => {
    if (instructionsPath === null) return;
    const result = await openInEditor(instructionsPath);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportHomeFailure(m(msg("Could not open instructions")), squashAtomCommandFailure(result));
    }
  };

  if (!allowed)
    return (
      <SettingsRow title={gt`Home`} description={gt`You don’t have permission to manage Home.`} />
    );
  return (
    <>
      <OrchestratorRow
        key={props.home.orchestratorThreadId ?? props.home.threadId}
        home={props.home}
        pending={pending}
        setPending={setPending}
      />
      <SettingsRow
        title={gt`Start fresh`}
        description={gt`Clears Home's memory of this chat. The history stays visible.`}
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => void runStartFresh()}
          >
            <T>Start fresh</T>
          </Button>
        }
      />
      {instructionsPath === null ? null : (
        <SettingsRow
          title={gt`Instructions`}
          description={
            environmentId === primaryEnvironmentId
              ? gt`AGENTS.md in the Home folder.`
              : gt`AGENTS.md in the Home folder on ${{ environment: props.environment.label }}: ${{ path: instructionsPath }}`
          }
          control={
            environmentId === primaryEnvironmentId ? (
              <Button size="sm" variant="outline" onClick={() => void editInstructions()}>
                <T>Edit</T>
              </Button>
            ) : null
          }
        />
      )}
      <SettingsRow
        title={gt`Remove Home`}
        description={gt`Home stops and its thread is archived. Adding Home again brings it back.`}
        control={
          <>
            <Button
              size="sm"
              variant="destructive-outline"
              disabled={pending}
              onClick={() => setConfirmingRemove(true)}
            >
              <T>Remove Home</T>
            </Button>
            <AlertDialog open={confirmingRemove} onOpenChange={setConfirmingRemove}>
              <AlertDialogPopup>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {environments.length > 1
                      ? gt`Remove Home from ${{ environment: props.environment.label }}?`
                      : gt`Remove Home?`}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {gt`Home stops and its thread is archived. Adding Home again brings it back.`}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogClose render={<Button variant="outline" />}>
                    <T>Cancel</T>
                  </AlertDialogClose>
                  <Button variant="destructive" onClick={() => void remove()}>
                    <T>Remove Home</T>
                  </Button>
                </AlertDialogFooter>
              </AlertDialogPopup>
            </AlertDialog>
          </>
        }
      />
    </>
  );
}
