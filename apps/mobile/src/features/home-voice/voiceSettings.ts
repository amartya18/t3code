import { useAtomValue } from "@effect/atom-react";
import { userHomeThreadRef } from "@t3tools/client-runtime/state/home";
import {
  DEFAULT_VOICE_GATE_MODEL,
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  type ModelSelection as ModelSelectionType,
  VoiceGateModel,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { writeFileAtomically } from "../../lib/atomic-file";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { userHomeAtom } from "../../state/home";
import { paradeeVoice, voiceTuning, type ParadeeVoiceId, type VoiceTuning } from "./voiceEngine";

export interface VoiceModeSettings {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelectionType;
  readonly voiceId: ParadeeVoiceId;
  readonly thinking: boolean;
  readonly gateModel: VoiceGateModel;
  readonly tuning: VoiceTuning;
}

const DEFAULT_VOICE_MODEL: ModelSelectionType = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-5-5",
  options: [{ id: "effort", value: "low" }],
};

const VOICE_PROJECT_TITLE = "voice";

const StoredVoiceSettings = Schema.Struct({
  environmentId: Schema.optional(EnvironmentId),
  projectId: Schema.optional(ProjectId),
  modelSelection: Schema.optional(ModelSelection),
  voiceId: Schema.optional(Schema.String),
  thinking: Schema.optional(Schema.Boolean),
  gateModel: Schema.optional(Schema.String),
  diagnostics: Schema.optional(Schema.Boolean),
  diagnosticsAudio: Schema.optional(Schema.Boolean),
  minSpeechMs: Schema.optional(Schema.Number),
  minSilenceMs: Schema.optional(Schema.Number),
  turnWaitMs: Schema.optional(Schema.Number),
  sendScore: Schema.optional(Schema.Number),
  agentCalls: Schema.optional(Schema.Boolean),
});
type StoredVoiceSettings = typeof StoredVoiceSettings.Type;
const isVoiceGateModel = Schema.is(VoiceGateModel);
const StoredVoiceSettingsJson = Schema.fromJsonString(StoredVoiceSettings);
const decodeStoredVoiceSettings = Schema.decodeSync(StoredVoiceSettingsJson);
const encodeStoredVoiceSettings = Schema.encodeSync(StoredVoiceSettingsJson);

const storedVoiceSettingsAtom = Atom.make<StoredVoiceSettings>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("home-voice:settings"),
);

async function settingsFile() {
  const { File, Paths } = await import("expo-file-system");
  return new File(Paths.document, "home-voice-settings.json");
}

let changedBeforeLoad = false;
export const storedVoiceSettingsLoaded: Promise<void> = settingsFile()
  .then(async (file) => (file.exists ? await file.text() : null))
  .then((raw) => {
    if (raw === null || changedBeforeLoad) return;
    appAtomRegistry.set(storedVoiceSettingsAtom, decodeStoredVoiceSettings(raw));
  })
  .catch(() => {});

export async function saveVoiceSettings(patch: StoredVoiceSettings) {
  changedBeforeLoad = true;
  const next = { ...appAtomRegistry.get(storedVoiceSettingsAtom), ...patch };
  appAtomRegistry.set(storedVoiceSettingsAtom, next);
  await writeFileAtomically(await settingsFile(), encodeStoredVoiceSettings(next));
}

const isVoiceProject = (project: { readonly title: string }) =>
  project.title.trim().toLowerCase() === VOICE_PROJECT_TITLE;

export const voiceModeSettingsOnAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): VoiceModeSettings | null => {
    const stored = get(storedVoiceSettingsAtom);
    const here = get(environmentProjects.projectsAtom).filter(
      (project) => project.environmentId === environmentId,
    );
    const project =
      here.find(
        (project) => stored.environmentId === environmentId && project.id === stored.projectId,
      ) ?? here.find(isVoiceProject);
    return project === undefined ? null : voiceModeSettings(stored, project);
  }).pipe(Atom.withLabel(`home-voice:mode-settings:${environmentId}`)),
);

export function useVoiceSessionSettings(session: {
  readonly thread: { readonly environmentId: EnvironmentId };
  readonly projectId: ProjectId;
}): VoiceModeSettings {
  return voiceModeSettings(useAtomValue(storedVoiceSettingsAtom), {
    environmentId: session.thread.environmentId,
    id: session.projectId,
  });
}

export const voiceModeSettingsAtom = Atom.make((get): VoiceModeSettings | null => {
  const stored = get(storedVoiceSettingsAtom);
  const home = userHomeThreadRef(get(userHomeAtom));
  const projects = get(environmentProjects.projectsAtom);
  const storedProject = projects.find(
    (project) => project.environmentId === stored.environmentId && project.id === stored.projectId,
  );
  const project =
    storedProject ??
    projects.find(
      (project) => project.environmentId === home?.environmentId && isVoiceProject(project),
    );
  return project === undefined ? null : voiceModeSettings(stored, project);
}).pipe(Atom.withLabel("home-voice:mode-settings"));

export const voiceDiagnosticsSettingsAtom = Atom.make((get) => {
  const stored = get(storedVoiceSettingsAtom);
  return { diagnostics: stored.diagnostics ?? false, audio: stored.diagnosticsAudio ?? false };
}).pipe(Atom.withLabel("home-voice:diagnostics-settings"));

export const voiceEngineSettingsAtom = Atom.make((get) => {
  const stored = get(storedVoiceSettingsAtom);
  return { voiceId: paradeeVoice(stored.voiceId), tuning: voiceTuning(stored) };
}).pipe(Atom.withLabel("home-voice:engine-settings"));

export const agentCallsSettingAtom = Atom.make(
  (get): boolean | undefined => get(storedVoiceSettingsAtom).agentCalls,
).pipe(Atom.withLabel("home-voice:agent-calls"));

export function useVoiceModeSettings(): VoiceModeSettings | null {
  return useAtomValue(voiceModeSettingsAtom);
}

export function voiceModeSettings(
  stored: StoredVoiceSettings,
  project: { readonly environmentId: EnvironmentId; readonly id: ProjectId },
): VoiceModeSettings {
  return {
    environmentId: project.environmentId,
    projectId: project.id,
    modelSelection: stored.modelSelection ?? DEFAULT_VOICE_MODEL,
    voiceId: paradeeVoice(stored.voiceId),
    thinking: stored.thinking ?? false,
    gateModel: isVoiceGateModel(stored.gateModel) ? stored.gateModel : DEFAULT_VOICE_GATE_MODEL,
    tuning: voiceTuning(stored),
  };
}
