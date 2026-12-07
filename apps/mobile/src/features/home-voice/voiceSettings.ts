import { useAtomValue } from "@effect/atom-react";
import { userHomeThreadRef } from "@t3tools/client-runtime/state/home";
import { EnvironmentId, ModelSelection, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { writeFileAtomically } from "../../lib/atomic-file";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { userHomeAtom } from "../../state/home";
import { voiceSessionAtom } from "./voiceSession";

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
});
type StoredVoiceSettings = typeof StoredVoiceSettings.Type;
const StoredVoiceSettingsJson = Schema.fromJsonString(StoredVoiceSettings);
const decodeStored = Schema.decodeSync(StoredVoiceSettingsJson);
const encodeStored = Schema.encodeSync(StoredVoiceSettingsJson);

const DEFAULT_VOICE_MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-5-5",
  options: [{ id: "effort", value: "low" }],
};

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

export type VoiceModeSettings = NonNullable<Atom.Type<typeof voiceModeSettingsAtom>>;

/** The voice agent relays on its own server, so its project is on the machine of whom it talks to. */
export const voiceSettingsOnAtom = Atom.family((environmentId: EnvironmentId | undefined) =>
  Atom.make((get) => {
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
  const { environmentId } =
    get(voiceSessionAtom)?.thread ?? userHomeThreadRef(get(userHomeAtom)) ?? {};
  return get(voiceSettingsOnAtom(environmentId));
}).pipe(Atom.withLabel("home-voice:mode-settings"));

export const voiceIdAtom = Atom.make((get): ParadeeVoiceId => {
  const { voiceId } = get(storedAtom);
  return PARADEE_VOICES.find(({ id }) => id === voiceId)?.id ?? "af_heart";
}).pipe(Atom.withLabel("home-voice:voice-id"));

export const voiceDiagnosticsSettingsAtom = Atom.make((get) => {
  const { diagnostics = false, diagnosticsAudio = false } = get(storedAtom);
  return { diagnostics, audio: diagnostics && diagnosticsAudio };
}).pipe(Atom.withLabel("home-voice:diagnostics-settings"));

export const agentCallsSettingAtom = Atom.make((get) => get(storedAtom).agentCalls).pipe(
  Atom.withLabel("home-voice:agent-calls"),
);

export function useVoiceModeSettings(): VoiceModeSettings | null {
  return useAtomValue(voiceModeSettingsAtom);
}
