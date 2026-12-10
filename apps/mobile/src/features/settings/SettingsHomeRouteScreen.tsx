import { useAtomValue } from "@effect/atom-react";
import type { HomeHost } from "@t3tools/client-runtime/state/home";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg, useGT } from "gt-react-native";
import { useState } from "react";
import { Alert } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { m } from "../../i18n/messages";
import { type EnvironmentPresentation, useEnvironments } from "../../state/environments";
import { homeEnvironment, homesAtom } from "../../state/home";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

function reportFailure(title: string, error: unknown) {
  Alert.alert(title, error instanceof Error ? error.message : m(msg("An error occurred.")));
}

/** Connected environments that can run Home, and those whose Home is on. Older servers do not report a Home folder. */
function homeEnvironments(
  environments: ReadonlyArray<EnvironmentPresentation>,
  homes: ReadonlyArray<HomeHost>,
) {
  return environments.filter(
    (environment) =>
      homes.some((home) => home.environmentId === environment.environmentId) ||
      (environment.connection.phase === "connected" &&
        environment.serverConfig?.homeWorkspaceRoot !== undefined),
  );
}

/** Each environment's own Home: turn it on or off, start fresh, and open it. */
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
          <HomeAlone environment={only} home={homeOn(only.environmentId)} />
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
                label={environment.label}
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
  if (home !== null) return <HomeOn home={home} label={environment.label} />;
  return (
    <>
      <SettingsSection
        title={gt`Runs on`}
        footer={gt`One agent that acts across your projects on the environment it runs on and the environments it links to. Home always runs in full access.`}
      >
        <ListChoiceRow label={environment.label} selected onPress={() => {}} />
      </SettingsSection>
      <HomeTurnOn environmentId={environment.environmentId} />
    </>
  );
}

function HomeTurnOn({ environmentId, title }: { environmentId: EnvironmentId; title?: string }) {
  const gt = useGT();
  const model = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (settings) => settings?.defaultModelSelection ?? null,
  );
  const enable = useAtomCommand(homeEnvironment.enable, { reportFailure: false });
  const openHome = useOpenHome();
  const [pending, setPending] = useState(false);

  const turnOn = async () => {
    if (model === null) return;
    setPending(true);
    const result = await enable({ environmentId, input: { modelSelection: model } });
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
        model === null
          ? gt`This environment has no default model. Set one there, or turn Home on from desktop or web to pick a model.`
          : gt`Starts with ${{ model: model.model }}, the environment's default model.`
      }
    >
      <SettingsRow
        icon="house"
        label={gt`Turn on Home`}
        disabled={pending || model === null}
        onPress={() => void turnOn()}
      />
    </SettingsSection>
  );
}

function HomeOn({ home: host, label, title }: { home: HomeHost; label: string; title?: string }) {
  const gt = useGT();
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
      <SettingsSection title={title}>
        <SettingsRow
          icon="house"
          label={gt`Open Home`}
          value={title === undefined ? label : undefined}
          onPress={() => openHome(host.environmentId, host.threadId)}
        />
      </SettingsSection>
      <SettingsSection>
        <SettingsRow
          icon="arrow.clockwise"
          label={gt`Start fresh`}
          disabled={pending}
          onPress={() => void runStartFresh()}
        />
        <SettingsRow icon="xmark" label={gt`Turn off`} disabled={pending} onPress={turnOff} />
      </SettingsSection>
    </>
  );
}
