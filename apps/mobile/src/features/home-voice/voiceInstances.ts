import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { type ModelCapabilities } from "@t3tools/contracts/model";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ServerConfig } from "@t3tools/contracts/server";
import {
  buildProviderOptionSelectionsFromDescriptors,
  getProviderOptionDescriptors,
  withImplicitFastModeDefault,
} from "@t3tools/shared/model";

const CLAUDE_DRIVER = "claudeAgent";
const VOICE_CLAUDE = ProviderInstanceId.make("claudeVoice");

export const DEFAULT_VOICE_MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-5-5",
  options: [{ id: "effort", value: "low" }],
};

export const isVoiceInstance = (instanceId: ProviderInstanceId) =>
  instanceId.startsWith(VOICE_CLAUDE);

export function withLowEffort(
  { options: _options, ...selection }: ModelSelection,
  capabilities: ModelCapabilities | null | undefined,
): ModelSelection {
  if (!capabilities) return selection;
  const descriptors = getProviderOptionDescriptors({
    caps: capabilities,
    selections: withImplicitFastModeDefault(capabilities, undefined),
  });
  const reasoning = descriptors.find((descriptor) => descriptor.type === "select");
  if (
    reasoning?.type !== "select" ||
    reasoning.promptInjectedValues?.includes("low") ||
    !reasoning.options.some((option) => option.id === "low")
  ) {
    return selection;
  }
  const options = buildProviderOptionSelectionsFromDescriptors(
    descriptors.map((descriptor) =>
      descriptor === reasoning ? { ...reasoning, currentValue: "low" } : descriptor,
    ),
  );
  return { ...selection, options: options ?? [] };
}

type VoiceConfig = Pick<ServerConfig, "providers" | "settings">;

function driverOf(config: VoiceConfig, instanceId: ProviderInstanceId) {
  return config.providers.find((provider) => provider.instanceId === instanceId)?.driver;
}

function homePathOf(config: VoiceConfig, instanceId: ProviderInstanceId) {
  const value = config.settings.providerInstances[instanceId]?.config;
  return typeof value === "object" && value !== null && "homePath" in value
    ? String(value.homePath ?? "").trim()
    : "";
}

function isUsable(config: VoiceConfig, projectId: ProjectId, instanceId: ProviderInstanceId) {
  return (
    config.providers.some((provider) => provider.instanceId === instanceId) &&
    resolveProjectProviderInstanceEnabled(config.settings, projectId, instanceId)
  );
}

function followHome(config: VoiceConfig, voicePick: ModelSelection, home: ModelSelection) {
  const { instanceId } = home;
  const driver = driverOf(config, instanceId);
  if (driver === driverOf(config, voicePick.instanceId)) return { ...voicePick, instanceId };
  if (driver === CLAUDE_DRIVER) return { ...DEFAULT_VOICE_MODEL, instanceId };
  const models = config.providers.find((provider) => provider.instanceId === instanceId)?.models;
  const model = models?.find((candidate) => candidate.isDefault) ?? models?.[0];
  return model === undefined
    ? home
    : withLowEffort({ instanceId, model: model.slug }, model.capabilities);
}

function withVoiceTwin(
  config: VoiceConfig,
  projectId: ProjectId,
  selection: ModelSelection,
): ModelSelection {
  const twin =
    isUsable(config, projectId, VOICE_CLAUDE) &&
    driverOf(config, VOICE_CLAUDE) === driverOf(config, selection.instanceId) &&
    homePathOf(config, VOICE_CLAUDE) === homePathOf(config, selection.instanceId);
  return twin ? { ...selection, instanceId: VOICE_CLAUDE } : selection;
}

export function voiceCallInstances(
  voicePick: ModelSelection,
  homeSelection: ModelSelection | null,
  config: VoiceConfig | null,
  projectId: ProjectId,
): { readonly turn: ModelSelection; readonly gate: ProviderInstanceId | undefined } {
  if (config === null) return { turn: voicePick, gate: undefined };
  const home =
    homeSelection !== null && isUsable(config, projectId, homeSelection.instanceId)
      ? homeSelection
      : null;
  const turn = home === null ? voicePick : followHome(config, voicePick, home);
  const gate =
    home !== null && driverOf(config, home.instanceId) === CLAUDE_DRIVER
      ? home.instanceId
      : driverOf(config, voicePick.instanceId) === CLAUDE_DRIVER
        ? voicePick.instanceId
        : undefined;
  return { turn: withVoiceTwin(config, projectId, turn), gate };
}
