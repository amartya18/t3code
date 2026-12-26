import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import { writeFileAtomically } from "../../lib/atomic-file";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { homesAtom } from "../../state/home";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { DEFAULT_VOICE_MODEL, voiceCallInstances } from "./voiceInstances";
import { voiceSessionAtom, type VoiceModeSettings } from "./voiceSession";

export type { VoiceModeSettings };

export const PARADEE_VOICES = [
  { id: "af_heart", name: "Heart" },
  { id: "bf_isabella", name: "Isabella" },
  { id: "am_puck", name: "Puck" },
  { id: "bm_fable", name: "Fable" },
] as const;
export type ParadeeVoiceId = (typeof PARADEE_VOICES)[number]["id"];

const StoredVoiceSettings = Schema.Struct({
  environmentId: Schema.optional(EnvironmentId),
  projectId: Schema.optional(ProjectId),
  modelSelection: Schema.optional(ModelSelection),
  voiceId: Schema.optional(Schema.String),
  diagnostics: Schema.optional(Schema.Boolean),
  diagnosticsAudio: Schema.optional(Schema.Boolean),
  agentCalls: Schema.optional(Schema.Boolean),
  liveEnvironments: Schema.optional(Schema.Array(EnvironmentId)),
});
type StoredVoiceSettings = typeof StoredVoiceSettings.Type;
const StoredVoiceSettingsJson = Schema.fromJsonString(StoredVoiceSettings);
const decodeStored = Schema.decodeSync(StoredVoiceSettingsJson);
const encodeStored = Schema.encodeSync(StoredVoiceSettingsJson);

const storedAtom = Atom.make<StoredVoiceSettings>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("home-voice:settings"),
);

async function settingsFile() {
  const { File, Paths } = await import("expo-file-system");
  return new File(Paths.document, "home-voice-settings.json");
}

let saved = false;
export const storedVoiceSettingsLoaded: Promise<void> = settingsFile()
  .then((file) => (file.exists ? file.text() : "{}"))
  .then((raw) => {
    if (!saved) appAtomRegistry.set(storedAtom, decodeStored(raw));
  })
  .catch(() => {});

export async function saveVoiceSettings(patch: StoredVoiceSettings) {
  saved = true;
  const next = { ...appAtomRegistry.get(storedAtom), ...patch };
  appAtomRegistry.set(storedAtom, next);
  await writeFileAtomically(await settingsFile(), encodeStored(next));
}

export const voiceSettingsOnAtom = Atom.family((environmentId: EnvironmentId | undefined) =>
  Atom.make((get): VoiceModeSettings | null => {
    const stored = get(storedAtom);
    const here = get(environmentProjects.projectsAtom).filter(
      (project) => project.environmentId === environmentId,
    );
    const project =
      here.find(({ id }) => stored.environmentId === environmentId && id === stored.projectId) ??
      here.find(({ title }) => title.trim().toLowerCase() === "voice");
    if (project === undefined) return null;
    return {
      environmentId: project.environmentId,
      projectId: project.id,
      modelSelection: stored.modelSelection ?? DEFAULT_VOICE_MODEL,
    };
  }).pipe(Atom.withLabel("home-voice:settings-on")),
);

export const voiceModeSettingsAtom = Atom.make((get) => {
  const { environmentId } = get(voiceSessionAtom)?.thread ?? get(homesAtom)[0] ?? {};
  return get(voiceSettingsOnAtom(environmentId));
}).pipe(Atom.withLabel("home-voice:mode-settings"));

export const homeModelSelectionAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ModelSelection | null => {
    const home = get(homesAtom).find((host) => host.environmentId === environmentId);
    if (home === undefined) return null;
    return (
      get(environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, home.threadId)))
        ?.modelSelection ?? null
    );
  }).pipe(Atom.withLabel("home-voice:home-model")),
);

export const voiceGateInstanceAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const settings = get(voiceSettingsOnAtom(environmentId));
    if (settings === null) return undefined;
    return voiceCallInstances(
      settings.modelSelection,
      get(homeModelSelectionAtom(environmentId)),
      get(serverEnvironment.configValueAtom(environmentId)),
      settings.projectId,
    ).gate;
  }).pipe(Atom.withLabel("home-voice:gate-instance")),
);

export const voiceIdAtom = Atom.make((get): ParadeeVoiceId => {
  const { voiceId } = get(storedAtom);
  return PARADEE_VOICES.find(({ id }) => id === voiceId)?.id ?? "af_heart";
}).pipe(Atom.withLabel("home-voice:voice-id"));

export const voiceDiagnosticsSettingsAtom = Atom.make((get) => {
  const { diagnostics = false, diagnosticsAudio = false } = get(storedAtom);
  return { diagnostics, audio: diagnostics && diagnosticsAudio };
}).pipe(Atom.withLabel("home-voice:diagnostics-settings"));

export const liveVoiceSettingAtom = Atom.family((id: EnvironmentId) =>
  Atom.make((get) => get(storedAtom).liveEnvironments?.includes(id) === true),
);

export function setLiveVoice(id: EnvironmentId, enabled: boolean) {
  const ids = new Set(appAtomRegistry.get(storedAtom).liveEnvironments);
  if (enabled) ids.add(id);
  else ids.delete(id);
  return saveVoiceSettings({ liveEnvironments: [...ids] });
}

export const agentCallsSettingAtom = Atom.make((get) => get(storedAtom).agentCalls).pipe(
  Atom.withLabel("home-voice:agent-calls"),
);

export function useVoiceModeSettings(): VoiceModeSettings | null {
  return useAtomValue(voiceModeSettingsAtom);
}
