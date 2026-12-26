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
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { msg, useGT } from "gt-react-native";
import { useState } from "react";
import { Alert } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Menu } from "../../components/ui/Menu";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { m } from "../../i18n/messages";
import { type EnvironmentPresentation, useEnvironments } from "../../state/environments";
import { homeEnvironment, homesAtom } from "../../state/home";
import {
  buildModelOptions,
  groupByProvider,
  resolveDefaultableModelSelection,
  resolveNewTaskModelSelection,
} from "../../lib/modelOptions";
import { useEnvironmentServerConfig, useThreadShell } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

function reportFailure(title: string, error: unknown) {
  Alert.alert(title, error instanceof Error ? error.message : m(msg("An error occurred.")));
}

export function SettingsHomeRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const homes = useAtomValue(homesAtom);
  const { environments } = useEnvironments();
  const blocks = homeEnvironments(environments, homes);
  const homeOn = (environmentId: EnvironmentId) =>
    homes.find((home) => home.environmentId === environmentId) ?? null;
  const [only] = blocks;
  return (
    <SettingsScreen title="Home">
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-3 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {only === undefined ? (
          <SettingsSection title={gt`Runs on`} footer={gt`No connected environment can run Home.`}>
            {[]}
          </SettingsSection>
        ) : blocks.length === 1 ? (
          <HomeAlone
            key={only.environmentId}
            environment={only}
            home={homeOn(only.environmentId)}
          />
        ) : (
          blocks.map((environment) => {
            const home = homeOn(environment.environmentId);
            return home === null ? (
              <HomeTurnOn
                key={environment.environmentId}
                environmentId={environment.environmentId}
                title={environment.label}
              />
            ) : (
              <HomeOn
                key={environment.environmentId}
                home={home}
                environment={environment}
                title={environment.label}
              />
            );
          })
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function useOpenHome() {
  const selectDetail = useSelectWorkspaceDetail();
  return (environmentId: EnvironmentId, threadId: string) =>
    selectDetail({ name: "Thread", params: { environmentId: String(environmentId), threadId } });
}

function HomeAlone(props: { environment: EnvironmentPresentation; home: HomeHost | null }) {
  const gt = useGT();
  const { environment, home } = props;
  if (home !== null) return <HomeOn home={home} environment={environment} />;
  return (
    <>
      <SettingsSection
        title={gt`Runs on`}
        footer={gt`Home works across your projects and linked environments. It can answer questions and approve requests for you.`}
      >
        <ListChoiceRow label={environment.label} selected onPress={() => {}} />
      </SettingsSection>
      <HomeTurnOn environmentId={environment.environmentId} />
    </>
  );
}

function homeAction(label: string, environment: string | undefined) {
  return { label, accessibilityLabel: environment ? `${label}, ${environment}` : undefined };
}

function HomeModelRow({
  environmentId,
  label,
  selection,
  disabled,
  onPick,
}: {
  environmentId: EnvironmentId;
  label: string;
  selection: ModelSelection | null;
  disabled: boolean;
  onPick: (selection: ModelSelection) => void;
}) {
  const gt = useGT();
  const config = useEnvironmentServerConfig(environmentId);
  const models = buildModelOptions(config, null, undefined, null);
  const current = models.find(
    ({ selection: model }) =>
      model.instanceId === selection?.instanceId && model.model === selection.model,
  );
  const description = current
    ? `${current.providerLabel} · ${current.label}`
    : (selection?.model ?? gt`No providers available.`);
  const row = (
    <ListRowLayout
      icon="slider.horizontal.3"
      label={label}
      description={description}
      disabled={disabled}
    />
  );
  if (disabled || !models.length) return row;
  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${description}`}
      title={label}
      actions={groupByProvider(models).map((provider) => ({
        id: provider.providerKey,
        title: provider.providerLabel,
        subactions: provider.models.map((model) => ({
          id: model.key,
          title: model.label,
          state: current?.key === model.key ? "on" : "off",
        })),
      }))}
      onPressAction={({ nativeEvent }) => {
        const model = models.find((option) => option.key === nativeEvent.event);
        if (model && model !== current) onPick(model.selection);
      }}
    >
      {row}
    </Menu>
  );
}

function HomeTurnOn({ environmentId, title }: { environmentId: EnvironmentId; title?: string }) {
  const gt = useGT();
  const config = useEnvironmentServerConfig(environmentId);
  const allowed = useAtomValue(homeEnvironment.enable.permissionAtom(environmentId));
  const [picked, setPicked] = useState<ModelSelection | null>(null);
  const [paired, setPaired] = useState(true);
  const [orchestrator, setOrchestrator] = useState<ModelSelection>();
  const model = resolveNewTaskModelSelection({
    draftSelection: picked,
    projectDefaultSelection: null,
    stickySelection: resolveDefaultableModelSelection(
      config,
      config?.settings.defaultModelSelection ?? null,
      null,
    ),
    modelOptions: buildModelOptions(config, null, undefined, null),
  });
  const input = config && homeSetupInput(config, model, paired ? orchestrator : null);
  const restoring = input?.modelSelection === null;
  const enable = useAtomCommand(homeEnvironment.enable, { reportFailure: false });
  const openHome = useOpenHome();
  const [pending, setPending] = useState(false);

  const turnOn = async () => {
    if (!input || pending) return;
    setPending(true);
    const result = await enable({ environmentId, input });
    setPending(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        reportFailure(m(msg("Could not turn on Home")), squashAtomCommandFailure(result));
      }
      return;
    }
    openHome(environmentId, result.value.threadId);
  };

  return (
    <SettingsSection
      title={title}
      footer={
        !allowed
          ? gt`You don’t have permission to manage Home.`
          : restoring
            ? gt`Restore Home with its previous models and history.`
            : gt`Home always runs in full access. Choose a model you trust with that.`
      }
    >
      {!restoring ? (
        <HomeModelRow
          environmentId={environmentId}
          label={gt`Model`}
          selection={model}
          onPick={setPicked}
          disabled={!allowed || pending}
        />
      ) : null}
      {!restoring && config?.homeOrchestratorSetup ? (
        <>
          <ListToggleRow
            label={gt`Orchestrator`}
            description={gt`Chat with Main while the Orchestrator manages your tasks. Turn this off to use one agent.`}
            value={paired}
            onValueChange={setPaired}
            disabled={!allowed || pending}
          />
          {paired ? (
            <HomeModelRow
              environmentId={environmentId}
              label={gt`Orchestrator model`}
              selection={orchestrator ?? model}
              onPick={setOrchestrator}
              disabled={!allowed || pending}
            />
          ) : null}
        </>
      ) : null}
      <SettingsRow
        icon="house"
        {...homeAction(restoring ? gt`Restore Home` : gt`Turn on Home`, title)}
        value={
          config?.homeOrchestratorSetup
            ? undefined
            : gt`Update the server to set up both agents together.`
        }
        valuePosition="below"
        disabled={!allowed || pending || !input}
        onPress={() => void turnOn()}
      />
    </SettingsSection>
  );
}

function OrchestratorSettings({
  home,
  pending,
  setPending,
  title,
}: {
  home: HomeHost;
  pending: boolean;
  setPending: (pending: boolean) => void;
  title?: string;
}) {
  const gt = useGT();
  const { environmentId, orchestratorThreadId } = home;
  const on = orchestratorThreadId !== null;
  const thread = useThreadShell(
    scopeThreadRef(environmentId, orchestratorThreadId ?? home.threadId),
  );
  const current = thread?.modelSelection;
  const [picked, setPicked] = useState<ModelSelection>();
  const open = useOpenHome();
  const setOrchestrator = useAtomCommand(homeEnvironment.setOrchestrator, { reportFailure: false });
  const change = async (modelSelection: ModelSelection | null) => {
    if (pending) return;
    setPending(true);
    const result = await setOrchestrator({
      environmentId,
      input: { modelSelection, expectedThreadId: orchestratorThreadId },
    });
    setPending(false);
    if (result._tag === "Success") setPicked(undefined);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(m(msg("Could not change the Orchestrator")), squashAtomCommandFailure(result));
    }
  };
  return (
    <SettingsSection
      title={on ? gt`Orchestrator · On` : gt`Orchestrator · Off`}
      footer={gt`Turning the Orchestrator on or off resets Home’s context. Chat history and watches stay.`}
    >
      {current ? (
        <HomeModelRow
          environmentId={environmentId}
          label={gt`Orchestrator model`}
          selection={picked ?? current}
          disabled={pending}
          onPick={setPicked}
        />
      ) : null}
      {on && picked && current && !modelSelectionsEqual(picked, current) ? (
        <SettingsRow
          icon="checkmark"
          {...homeAction(gt`Save model`, title)}
          disabled={pending}
          onPress={() => void change(picked)}
        />
      ) : null}
      {on ? (
        <SettingsRow
          icon="bubble.left"
          {...homeAction(gt`Open Orchestrator`, title)}
          onPress={() => open(environmentId, orchestratorThreadId)}
        />
      ) : null}
      <SettingsRow
        icon="bolt.circle"
        {...homeAction(on ? gt`Turn off` : gt`Turn on`, title)}
        disabled={pending || (!on && !current)}
        onPress={() => {
          if (on) void change(null);
          else if (current) void change(picked ?? current);
        }}
      />
    </SettingsSection>
  );
}

function HomeOn({
  home: host,
  environment,
  title,
}: {
  home: HomeHost;
  environment: EnvironmentPresentation;
  title?: string;
}) {
  const gt = useGT();
  const allowed = useAtomValue(homeEnvironment.setOrchestrator.permissionAtom(host.environmentId));
  const online = environment.connection.phase === "connected";
  const startFresh = useAtomCommand(homeEnvironment.startFresh, { reportFailure: false });
  const disable = useAtomCommand(homeEnvironment.disable, { reportFailure: false });
  const openHome = useOpenHome();
  const [pending, setPending] = useState(false);

  const runStartFresh = async () => {
    setPending(true);
    const result = await startFresh({ environmentId: host.environmentId, input: {} });
    setPending(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        reportFailure(m(msg("Could not start a fresh Home")), squashAtomCommandFailure(result));
      }
      return;
    }
    openHome(host.environmentId, result.value.threadId);
  };

  const turnOff = () =>
    Alert.alert(
      m(msg("Turn off Home?")),
      m(msg("Home stops and its thread is archived. Turning Home on again brings it back.")),
      [
        { text: m(msg("Cancel")), style: "cancel" },
        {
          text: m(msg("Turn off")),
          style: "destructive",
          onPress: () => {
            setPending(true);
            void disable({ environmentId: host.environmentId, input: {} }).then((result) => {
              setPending(false);
              if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                reportFailure(m(msg("Could not turn off Home")), squashAtomCommandFailure(result));
              }
            });
          },
        },
      ],
    );

  return (
    <>
      <SettingsSection
        title={title}
        footer={
          !online
            ? gt`${{ environment: environment.label }} is offline. Reconnect to manage this Home.`
            : !allowed
              ? gt`You don’t have permission to manage Home.`
              : undefined
        }
      >
        <SettingsRow
          icon="house"
          {...homeAction(gt`Open Home`, title)}
          value={title === undefined ? environment.label : undefined}
          onPress={() => openHome(host.environmentId, host.threadId)}
        />
      </SettingsSection>
      {allowed && online ? (
        <OrchestratorSettings
          key={host.orchestratorThreadId ?? host.threadId}
          home={host}
          pending={pending}
          setPending={setPending}
          title={title}
        />
      ) : null}
      {allowed && online ? (
        <SettingsSection>
          <SettingsRow
            icon="arrow.clockwise"
            {...homeAction(gt`Start fresh`, title)}
            disabled={pending}
            onPress={() => void runStartFresh()}
          />
          <SettingsRow
            icon="xmark"
            {...homeAction(gt`Turn off Home`, title)}
            disabled={pending}
            onPress={turnOff}
          />
        </SettingsSection>
      ) : null}
    </>
  );
}
