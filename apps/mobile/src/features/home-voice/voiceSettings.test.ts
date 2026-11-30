import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { voiceModeSettings } from "./voiceSettings";

vi.mock("react-native", () => ({ Platform: { OS: "ios", Version: "26.0" } }));
vi.mock("../../../modules/t3-voice-mode", () => ({ voiceEngine: null }));
vi.mock("../../lib/atomic-file", () => ({}));
vi.mock("../../state/atom-registry", () => ({}));
vi.mock("../../state/projects", () => ({}));
vi.mock("../../state/home", () => ({}));
vi.mock("@t3tools/client-runtime/state/home", () => ({}));

const PROJECT = { environmentId: EnvironmentId.make("env"), id: ProjectId.make("voice") };

it("turns thinking fillers on until they are switched off", () => {
  expect(voiceModeSettings({}, PROJECT).fillers).toBe(true);
  expect(voiceModeSettings({ fillers: false }, PROJECT).fillers).toBe(false);
});
