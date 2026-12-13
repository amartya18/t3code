import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { HomeHost } from "@t3tools/client-runtime/state/home";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ModelSelection, ServerProvider, ThreadId } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, msg, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useOpenInPreferredEditor } from "../../editorPreferences";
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
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const HOME_DESCRIPTION = msg(
  "One agent that acts across your projects on the environment it runs on and the environments it links to. It can answer questions and approve requests for you there.",
);

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

/** Settings page for Home: one block per environment that runs or can run its own Home. */
export function HomeSettings() {
  const gt = useGT();
  const messages = useMessages();
  const searchableSetting = useSearchableSetting();
  const homes = useAtomValue(homesAtom);
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const blocks = environments
    .filter(
      (environment) =>
        homes.some((home) => home.environmentId === environment.environmentId) ||
        (environment.connection.phase === "connected" &&
          environment.serverConfig?.homeWorkspaceRoot !== undefined),
    )
    .toSorted(
      (left, right) =>
        Number(right.environmentId === primaryEnvironmentId) -
        Number(left.environmentId === primaryEnvironmentId),
    );
  const homeOn = (environmentId: EnvironmentId) =>
    homes.find((home) => home.environmentId === environmentId) ?? null;
  const [only] = blocks;
  if (only === undefined || blocks.length === 1) {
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
          ) : (
            <HomeAloneRows
              key={only.environmentId}
              environment={only}
              home={homeOn(only.environmentId)}
            />
          )}
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <SettingsPageContainer>
      <SettingsSection title="Home">
        <SettingsRow {...searchableSetting("home")} description={messages(HOME_DESCRIPTION)} />
      </SettingsSection>
      {blocks.map((environment) => {
        const home = homeOn(environment.environmentId);
        return (
          <SettingsSection
            key={environment.environmentId}
            title={environment.label}
            headerAction={home === null ? null : <OpenHomeButton home={home} />}
          >
            {home === null ? (
              <HomeTurnOnRow environmentId={environment.environmentId} />
            ) : (
              <HomeOnRows home={home} environment={environment} />
            )}
          </SettingsSection>
        );
      })}
    </SettingsPageContainer>
  );
}

function HomeAloneRows(props: { environment: EnvironmentPresentation; home: HomeHost | null }) {
  const gt = useGT();
  const messages = useMessages();
  const searchableSetting = useSearchableSetting();
  const { environment, home } = props;
  return (
    <>
      <SettingsRow
        {...searchableSetting("home")}
        description={messages(HOME_DESCRIPTION)}
        control={home === null ? null : <OpenHomeButton home={home} />}
      />
      <SettingsRow
        title={gt`Runs on`}
        description={
          home === null || environment.connection.phase === "connected"
            ? gt`The environment that hosts Home. Keep it running so Home stays reachable.`
            : gt`${{ environment: environment.label }} is offline.`
        }
        control={<span className="text-sm text-muted-foreground">{environment.label}</span>}
      />
      {home === null ? (
        <HomeTurnOnRow environmentId={environment.environmentId} />
      ) : (
        <HomeOnRows home={home} environment={environment} />
      )}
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
function useHomeModel(environmentId: EnvironmentId) {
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
  const selection =
    picked !== null && usable(picked.instanceId)
      ? picked
      : settings.defaultModelSelection && usable(settings.defaultModelSelection.instanceId)
        ? settings.defaultModelSelection
        : fallbackEntry && fallbackModel
          ? createModelSelection(fallbackEntry.instanceId, fallbackModel)
          : null;
  const picker =
    selection === null ? (
      <span className="text-sm text-muted-foreground">{gt`No providers available.`}</span>
    ) : (
      <ProviderModelPicker
        environmentId={environmentId}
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
  return { selection, picker };
}

function HomeTurnOnRow({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const { selection, picker } = useHomeModel(environmentId);
  const enable = useAtomCommand(homeEnvironment.enable, { reportFailure: false });
  const navigateToThread = useNavigateToThread();
  const [pending, setPending] = useState(false);

  const turnOn = async () => {
    if (selection === null) return;
    setPending(true);
    const result = await enable({ environmentId, input: { modelSelection: selection } });
    setPending(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        reportHomeFailure(m(msg("Could not turn on Home")), squashAtomCommandFailure(result));
      }
      return;
    }
    await navigateToThread(environmentId, result.value.threadId);
  };

  return (
    <SettingsRow
      title={gt`Model`}
      description={gt`Home always runs in full access. Choose a model you trust with that.`}
      control={
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {picker}
          <Button size="sm" disabled={pending || selection === null} onClick={() => void turnOn()}>
            <T>Turn on Home</T>
          </Button>
        </div>
      }
    />
  );
}

function OrchestratorRow({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const orchestratorThreadId = useEnvironmentSettings(
    environmentId,
    (settings) => settings.home.orchestratorThreadId,
  );
  const { selection, picker } = useHomeModel(environmentId);
  const setOrchestrator = useAtomCommand(homeEnvironment.setOrchestrator, {
    reportFailure: false,
  });
  const navigateToThread = useNavigateToThread();
  const [pending, setPending] = useState(false);

  const change = async (modelSelection: ModelSelection | null) => {
    setPending(true);
    const result = await setOrchestrator({ environmentId, input: { modelSelection } });
    setPending(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportHomeFailure(
        m(msg("Could not change the Orchestrator")),
        squashAtomCommandFailure(result),
      );
    }
  };

  return (
    <SettingsRow
      title={gt`Orchestrator`}
      description={gt`A second agent behind Home that launches, watches and settles threads. Home then talks with you and passes on only what needs you. Turning it on or off starts Home fresh.`}
      control={
        orchestratorThreadId === null ? (
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {picker}
            <Button
              size="sm"
              disabled={pending || selection === null}
              onClick={() => void change(selection)}
            >
              <T>Turn on</T>
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-1.5">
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
          </div>
        )
      }
    />
  );
}

function HomeOnRows(props: { home: HomeHost; environment: EnvironmentPresentation }) {
  const gt = useGT();
  const { environmentId, threadId } = props.home;
  const thread = useThreadShell(scopeThreadRef(environmentId, threadId));
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_PROVIDERS;
  const startFresh = useAtomCommand(homeEnvironment.startFresh, { reportFailure: false });
  const disable = useAtomCommand(homeEnvironment.disable, { reportFailure: false });
  const openInEditor = useOpenInPreferredEditor(environmentId, config?.availableEditors ?? []);
  const navigateToThread = useNavigateToThread();
  const [pending, setPending] = useState(false);

  const modelSelection = thread?.modelSelection ?? null;
  const modelEntry = modelSelection
    ? deriveProviderInstanceEntries(providers).find(
        (entry) => entry.instanceId === modelSelection.instanceId,
      )
    : undefined;
  const model = modelEntry?.models.find((option) => option.slug === modelSelection?.model);
  const modelLabel =
    modelSelection === null
      ? null
      : model
        ? getTriggerDisplayModelName(model, modelEntry?.driverKind)
        : modelSelection.model;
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

  const turnOff = async () => {
    setPending(true);
    const result = await disable({ environmentId, input: {} });
    setPending(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportHomeFailure(m(msg("Could not turn off Home")), squashAtomCommandFailure(result));
    }
  };

  const editInstructions = async () => {
    if (instructionsPath === null) return;
    const result = await openInEditor(instructionsPath);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportHomeFailure(m(msg("Could not open instructions")), squashAtomCommandFailure(result));
    }
  };

  return (
    <>
      {modelLabel === null ? null : (
        <SettingsRow
          title={gt`Model`}
          control={<span className="text-sm text-muted-foreground">{modelLabel}</span>}
        />
      )}
      <OrchestratorRow environmentId={environmentId} />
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
        title={gt`Turn off`}
        description={gt`Home stops and its thread is archived. Turning Home on again brings it back.`}
        control={
          <Button
            size="sm"
            variant="destructive-outline"
            disabled={pending}
            onClick={() => void turnOff()}
          >
            <T>Turn off</T>
          </Button>
        }
      />
    </>
  );
}
