import { selectableProviderOptionChoices } from "@t3tools/client-runtime/model-traits";
import type { ModelSelection } from "@t3tools/contracts";
import { getProviderOptionCurrentValue } from "@t3tools/shared/model";

import { buildModelOptions, type ModelOption } from "../../lib/modelOptions";
import {
  applyProviderOptionSelection,
  resolveProviderOptionDescriptors,
} from "../../lib/providerOptions";
import { useEnvironmentServerConfig } from "../../state/entities";
import { isVoiceInstance } from "./voiceInstances";
import { useVoiceModeSettings } from "./voiceSettings";

export function voiceReasoning(option: ModelOption | undefined, selection: ModelSelection) {
  const descriptors = resolveProviderOptionDescriptors({
    capabilities: option?.capabilities,
    selections: selection.options,
  });
  const descriptor = descriptors.find((candidate) => candidate.type === "select");
  if (descriptor?.type !== "select") return null;
  return {
    label: descriptor.label,
    current: getProviderOptionCurrentValue(descriptor, selection),
    choices: selectableProviderOptionChoices(descriptor),
    select: (value: string): ModelSelection => ({
      ...selection,
      options: applyProviderOptionSelection(descriptors, { id: descriptor.id, value }) ?? [],
    }),
  };
}

export function withLowEffort(option: ModelOption): ModelSelection {
  const { options: _options, ...selection } = option.selection;
  const reasoning = voiceReasoning(option, selection);
  return reasoning?.choices.some((choice) => choice.id === "low")
    ? reasoning.select("low")
    : selection;
}

export function useVoiceModelOptions() {
  const settings = useVoiceModeSettings();
  const config = useEnvironmentServerConfig(settings?.environmentId ?? null);
  const selection = settings?.modelSelection ?? null;
  const options = buildModelOptions(
    config,
    selection,
    undefined,
    settings?.projectId ?? null,
  ).filter((option) => !option.isUnavailable && !isVoiceInstance(option.selection.instanceId));
  const selected = options.find(
    (option) =>
      option.selection.instanceId === selection?.instanceId &&
      option.selection.model === selection.model,
  );
  return { options, selected };
}
