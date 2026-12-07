import {
  ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type ModelSelection,
  type ProjectId,
  type ServerConfig,
} from "@t3tools/contracts";

const CLAUDE = ProviderInstanceId.make("claudeAgent");
const VOICE_CLAUDE = ProviderInstanceId.make("claudeVoice");

export const isVoiceInstance = (instanceId: ProviderInstanceId) =>
  instanceId.startsWith(VOICE_CLAUDE);

export function voiceTurnSelection(
  selection: ModelSelection,
  config: Pick<ServerConfig, "providers" | "settings"> | null,
  projectId: ProjectId,
): ModelSelection {
  if (selection.instanceId !== CLAUDE || config === null) return selection;
  const available =
    config.providers.some(({ instanceId }) => instanceId === VOICE_CLAUDE) &&
    resolveProjectProviderInstanceEnabled(config.settings, projectId, VOICE_CLAUDE);
  return available ? { ...selection, instanceId: VOICE_CLAUDE } : selection;
}
