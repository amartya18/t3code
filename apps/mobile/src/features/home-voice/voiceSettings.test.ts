import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { voiceModeSettings } from "./voiceSettings";

vi.mock("react-native", () => ({ Platform: { OS: "ios", Version: "26.0" } }));
vi.mock("../../../modules/t3-voice-mode", () => ({ voiceEngine: null }));
vi.mock("../../state/projects", () => ({ environmentProjects: {} }));
vi.mock("../../state/home", () => ({ userHomeAtom: null }));

const project = { environmentId: EnvironmentId.make("env-1"), id: ProjectId.make("voice") };

describe("voiceModeSettings", () => {
  it("runs the barge-in gate on the stored model", () => {
    expect(voiceModeSettings({ gateModel: "claude-haiku-4-5" }, project).gateModel).toBe(
      "claude-haiku-4-5",
    );
  });

  it("falls back to Sonnet 5.5 when none is stored or the stored one is no longer offered", () => {
    expect(voiceModeSettings({}, project).gateModel).toBe("claude-sonnet-5-5");
    expect(voiceModeSettings({ gateModel: "claude-opus-5-5" }, project).gateModel).toBe(
      "claude-sonnet-5-5",
    );
  });
});
