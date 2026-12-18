import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { MenuAction } from "@react-native-menu/menu";
import { useGT } from "gt-react-native";
import { useEffect, useState, type ComponentProps } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { voiceEngine } from "../../../modules/t3-voice-mode";
import { voipCalls } from "../../../modules/t3-voip-call";
import * as Dialog from "../../components/ui/Dialog";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Menu } from "../../components/ui/Menu";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { groupByProvider, type ModelOption } from "../../lib/modelOptions";
import { useProjects } from "../../state/entities";
import type { EnvironmentId } from "@t3tools/contracts";
import { serverEnvironment } from "../../state/server";
import { homesAtom, homeEnvironment } from "../../state/home";
import { SettingsSection } from "../settings/components/SettingsSection";
import { engineConfig, VOICE_SUPPORT } from "./voiceEngine";
import { setVoiceDiagnostics } from "./voiceDiagnostics";
import { withLowEffort } from "./voiceInstances";
import { useVoiceModelOptions, voiceReasoning } from "./voiceModels";
import { liveVoice, liveVoiceError } from "./liveVoice";
import { voiceSessionAtom } from "./voiceSession";
import {
  agentCallsSettingAtom,
  liveVoiceSettingAtom,
  setLiveVoice,
  PARADEE_VOICES,
  saveVoiceSettings,
  useVoiceModeSettings,
  voiceDiagnosticsSettingsAtom,
  voiceIdAtom,
} from "./voiceSettings";

function MenuRow<Id extends string>(props: {
  readonly icon: ComponentProps<typeof ListRowLayout>["icon"];
  readonly label: string;
  readonly value: string;
  readonly choices: ReadonlyArray<{ readonly id: Id; readonly label: string }>;
  readonly selected: Id | undefined;
  readonly onSelect: (id: Id) => void;
}) {
  return (
    <Menu
      actions={props.choices.map(({ id, label }) => ({
        id,
        title: label,
        state: id === props.selected ? "on" : "off",
      }))}
      onPressAction={({ nativeEvent }) => {
        const picked = props.choices.find(({ id }) => id === nativeEvent.event);
        if (picked !== undefined) props.onSelect(picked.id);
      }}
    >
      <MenuRowButton icon={props.icon} label={props.label} value={props.value} />
    </Menu>
  );
}

function MenuRowButton(props: {
  readonly icon: ComponentProps<typeof ListRowLayout>["icon"];
  readonly label: string;
  readonly value: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.label}, ${props.value}`}
      className="active:opacity-70"
    >
      <ListRowLayout icon={props.icon} label={props.label} detail={props.value} />
    </Pressable>
  );
}

function VoiceRows() {
  const gt = useGT();
  const voiceId = useAtomValue(voiceIdAtom);
  const settings = useVoiceModeSettings();
  const { options, selected } = useVoiceModelOptions();
  if (settings === null) return null;
  const reasoning = voiceReasoning(selected, settings.modelSelection);
  const modelActions = (models: ReadonlyArray<ModelOption>) =>
    models.map((model): MenuAction => ({
      id: model.key,
      title: model.label,
      state: model.key === selected?.key ? "on" : "off",
    }));
  return (
    <>
      <MenuRow
        icon="mic"
        label={gt`Voice`}
        value={PARADEE_VOICES.find(({ id }) => id === voiceId)?.name ?? ""}
        choices={PARADEE_VOICES.map(({ id, name }) => ({ id, label: name }))}
        selected={voiceId}
        onSelect={(id) => void saveVoiceSettings({ voiceId: id })}
      />
      <Menu
        actions={groupByProvider(options).map(({ providerKey, providerLabel, models }) => ({
          id: providerKey,
          title: providerLabel,
          subactions: [
            ...modelActions(models.filter((model) => !model.isLegacy)),
            {
              id: `${providerKey}:older`,
              title: gt`Older models`,
              subactions: modelActions(models.filter((model) => model.isLegacy)),
            },
          ],
        }))}
        onPressAction={({ nativeEvent }) => {
          const picked = options.find((option) => option.key === nativeEvent.event);
          if (picked)
            void saveVoiceSettings({
              modelSelection: withLowEffort(picked.selection, picked.capabilities),
            });
        }}
      >
        <MenuRowButton
          icon="cube"
          label={gt`Model`}
          value={selected?.label ?? settings.modelSelection.model}
        />
      </Menu>
      {reasoning === null ? null : (
        <MenuRow
          icon="brain"
          label={reasoning.label}
          value={reasoning.choices.find(({ id }) => id === reasoning.current)?.label ?? ""}
          choices={reasoning.choices}
          selected={String(reasoning.current)}
          onSelect={(id) => void saveVoiceSettings({ modelSelection: reasoning.select(id) })}
        />
      )}
    </>
  );
}

export function VoiceSessionSheet() {
  const gt = useGT();
  const navigation = useNavigation();
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        presentation="native"
        title={gt`Session settings`}
        onClose={() => navigation.goBack()}
      />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="p-4">
        <SettingsSection title={gt`Voice mode`} footer={gt`Kept for your next sessions.`}>
          <VoiceRows />
        </SettingsSection>
      </ScrollView>
    </View>
  );
}

function LiveVoiceRow({ id, hasWorker }: { id: EnvironmentId; hasWorker: boolean }) {
  const gt = useGT();
  const enabled = useAtomValue(liveVoiceSettingAtom(id));
  const config = useAtomValue(serverEnvironment.configValueAtom(id));
  const permitted = useAtomValue(homeEnvironment.liveVoice.permissionAtom(id));
  if (!enabled && (!liveVoice || !config?.liveVoice)) return null;
  const available = liveVoice && config?.liveVoice === "available" && permitted;
  return (
    <ListToggleRow
      icon={{ ios: "waveform", android: "smartphone" }}
      label={[gt`GPT-Live for Main`, config?.environment.label].filter(Boolean).join(" · ")}
      description={
        !available
          ? liveVoiceError("setup")
          : !hasWorker
            ? liveVoiceError("changed")
            : gt`Outgoing calls use your included Codex allowance. OpenAI receives audio, recent chat, open questions and replies. Your server keeps transcripts and sends requests to Main. T3 does not record audio.`
      }
      disabled={!enabled && (!available || !hasWorker)}
      value={enabled}
      onValueChange={(on) => void setLiveVoice(id, on)}
    />
  );
}

export function HomeVoiceSettingsSection() {
  const gt = useGT();
  const settings = useVoiceModeSettings();
  const homes = useAtomValue(homesAtom);
  const home = homes[0];
  const environmentId = settings?.environmentId ?? home?.environmentId;
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const project = projects.find((candidate) => candidate.id === settings?.projectId);
  if (VOICE_SUPPORT === "unavailable") return null;
  return (
    <SettingsSection
      title={gt`Voice mode`}
      footer={gt`Starts from the voice button in Home's chat. Saved on this device.`}
    >
      {homes.map(({ environmentId: id, orchestratorThreadId }) => (
        <LiveVoiceRow key={id} id={id} hasWorker={orchestratorThreadId !== null} />
      ))}
      <MenuRow
        icon="folder"
        label={gt`Project`}
        value={project?.title ?? gt`None found`}
        choices={projects.map(({ id, title }) => ({ id, label: title }))}
        selected={project?.id}
        onSelect={(projectId) => void saveVoiceSettings({ environmentId, projectId })}
      />
      <VoiceRows />
      {voipCalls === null || VOICE_SUPPORT !== "available" ? null : <AgentCallsRow />}
      <VoiceDownloadRow />
    </SettingsSection>
  );
}

function AgentCallsRow() {
  const gt = useGT();
  return (
    <ListToggleRow
      icon={{ ios: "phone", android: "smartphone" }}
      label={gt`Let agents call me`}
      description={gt`Agents can ring this phone when they need you; answering starts a voice call.`}
      value={useAtomValue(agentCallsSettingAtom) === true}
      onValueChange={(on) => void saveVoiceSettings({ agentCalls: on })}
    />
  );
}

export function VoiceDiagnosticsSection() {
  const gt = useGT();
  const { diagnostics, audio } = useAtomValue(voiceDiagnosticsSettingsAtom);
  if (VOICE_SUPPORT === "unavailable") return null;
  return (
    <SettingsSection
      title={gt`Diagnostics`}
      footer={gt`After each voice call, sends what the phone heard and did to your T3 server, to help fix voice problems. This includes words it heard but didn't send. The server keeps it until you delete it, and nothing goes anywhere else.`}
    >
      <ListToggleRow
        icon="stethoscope"
        label={gt`Voice diagnostics`}
        value={diagnostics}
        onValueChange={(on) => void setVoiceDiagnostics({ diagnostics: on })}
      />
      <ListToggleRow
        icon="mic"
        label={gt`Include call audio`}
        description={gt`Also sends a recording of your side of the call.`}
        disabled={!diagnostics}
        value={audio}
        onValueChange={(on) => void setVoiceDiagnostics({ diagnosticsAudio: on })}
      />
    </SettingsSection>
  );
}

function VoiceDownloadRow() {
  const gt = useGT();
  const voiceId = useAtomValue(voiceIdAtom);
  const sessionLive = useAtomValue(voiceSessionAtom) !== null;
  const [bytes, setBytes] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the models live on disk, measured by the native engine
  useEffect(() => {
    void voiceEngine
      ?.configure(engineConfig(voiceId))
      .then(() => voiceEngine?.modelStatus())
      .then(
        (status) => setBytes(status?.bytesOnDisk ?? 0),
        () => {},
      );
  }, [voiceId]);

  const label = gt`Voice download`;
  const size = bytes === 0 ? gt`None` : formatBytes(bytes);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${size}`}
      accessibilityHint={gt`Deletes the voice download`}
      disabled={bytes === 0 || sessionLive}
      onPress={() =>
        Dialog.confirm({
          title: gt`Delete the voice download?`,
          message: gt`Your next voice session downloads it again, about 700 MB.`,
          confirmText: gt`Delete`,
          destructive: true,
          onConfirm: () =>
            void voiceEngine?.deleteModels().then(
              () => setBytes(0),
              () => Dialog.alert(gt`Couldn't delete the voice download`),
            ),
        })
      }
      className="active:opacity-70"
    >
      <ListRowLayout icon="arrow.down.circle" label={label} detail={size} />
    </Pressable>
  );
}
