import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ModelCapabilities } from "@t3tools/contracts/model";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ModelOption } from "../../lib/modelOptions";
import { voiceCallInstances, withLowEffort } from "./voiceInstances";
import { voiceReasoning } from "./voiceModels";

vi.mock("./voiceSettings", () => ({}));
vi.mock("../../state/entities", () => ({ useEnvironmentServerConfig: () => null }));

const EFFORT: ModelCapabilities = {
  optionDescriptors: [
    {
      id: "effort",
      label: "Reasoning",
      type: "select",
      options: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium", isDefault: true },
        { id: "high", label: "High" },
        { id: "ultrathink", label: "Ultrathink" },
      ],
      promptInjectedValues: ["ultrathink"],
    },
  ],
};

function model(slug: string, input: Partial<ModelOption> = {}): ModelOption {
  return {
    key: `claudeAgent:${slug}`,
    slug,
    label: slug,
    subtitle: "",
    providerKey: "claudeAgent",
    providerLabel: "Claude",
    providerDriver: "claudeAgent",
    isDefault: false,
    isLegacy: false,
    capabilities: EFFORT,
    selection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: slug },
    ...input,
  };
}

const opus = model("claude-opus-5-5");

describe("voiceReasoning", () => {
  it("offers the model's levels without prompt-only ones", () => {
    const reasoning = voiceReasoning(opus, withLowEffort(opus.selection, opus.capabilities));
    expect(reasoning?.label).toBe("Reasoning");
    expect(reasoning?.current).toBe("low");
    expect(reasoning?.choices.map((choice) => choice.id)).toEqual(["low", "medium", "high"]);
  });

  it("changes only the reasoning level of the pick", () => {
    const next = voiceReasoning(opus, withLowEffort(opus.selection, opus.capabilities))?.select(
      "high",
    );
    expect(next).toEqual({
      instanceId: "claudeAgent",
      model: "claude-opus-5-5",
      options: [{ id: "effort", value: "high" }],
    });
    expect(voiceReasoning(opus, next!)?.current).toBe("high");
  });

  it("has no control for a model without reasoning levels", () => {
    const plain = model("custom", { capabilities: null });
    expect(voiceReasoning(plain, plain.selection)).toBeNull();
    expect(withLowEffort(plain.selection, plain.capabilities)).toEqual(plain.selection);
  });
});

describe("voiceCallInstances", () => {
  const MMP_HOME = "/home/amar/.claude-mmp";
  const voice = ProjectId.make("voice");
  const pick = (instanceId: string, model: string, effort?: string): ModelSelection => ({
    instanceId: ProviderInstanceId.make(instanceId),
    model,
    ...(effort === undefined ? {} : { options: [{ id: "effort", value: effort }] }),
  });
  const config = (input: { mmpOff?: boolean; twinHome?: string } = {}) =>
    ({
      providers: [
        { instanceId: "claudeAgent", driver: "claudeAgent", models: [] },
        { instanceId: "claudeAgent_claude_mmp", driver: "claudeAgent", models: [] },
        { instanceId: "claudeVoice", driver: "claudeAgent", models: [] },
        {
          instanceId: "antigravity",
          driver: "antigravity",
          models: [
            { slug: "gemini-flash", capabilities: null },
            { slug: "gemini-pro", isDefault: true, capabilities: EFFORT },
          ],
        },
      ],
      settings: {
        providerInstances: {
          claudeAgent_claude_mmp: { driver: "claudeAgent", config: { homePath: MMP_HOME } },
          claudeVoice: {
            driver: "claudeAgent",
            config: { binaryPath: "claude-no-thinking", homePath: input.twinHome },
          },
          antigravity: { driver: "antigravity", enabled: true },
        },
        projectSettingsOverrides: input.mmpOff
          ? { voice: { providerInstances: { claudeAgent_claude_mmp: { enabled: false } } } }
          : {},
      },
    }) as unknown as Parameters<typeof voiceCallInstances>[2];
  const haiku = pick("claudeAgent", "claude-haiku-5-5", "low");
  const flash = pick("antigravity", "gemini-flash");
  const homeOnMmp = pick("claudeAgent_claude_mmp", "claude-opus-5-5", "high");

  it.each([
    {
      when: "Home is unknown, the pick runs on the voice twin that shares its account",
      voicePick: haiku,
      home: null,
      input: {},
      turn: pick("claudeVoice", "claude-haiku-5-5", "low"),
      gate: "claudeAgent",
    },
    {
      when: "Home's Claude account is off for the voice project, nothing follows it",
      voicePick: haiku,
      home: homeOnMmp,
      input: { mmpOff: true },
      turn: pick("claudeVoice", "claude-haiku-5-5", "low"),
      gate: "claudeAgent",
    },
    {
      when: "Home moved to another Claude account, the pick keeps its model there",
      voicePick: haiku,
      home: homeOnMmp,
      input: {},
      turn: pick("claudeAgent_claude_mmp", "claude-haiku-5-5", "low"),
      gate: "claudeAgent_claude_mmp",
    },
    {
      when: "the voice twin lives on Home's account, the call uses the twin",
      voicePick: haiku,
      home: homeOnMmp,
      input: { twinHome: MMP_HOME },
      turn: pick("claudeVoice", "claude-haiku-5-5", "low"),
      gate: "claudeAgent_claude_mmp",
    },
    {
      when: "Home is on another provider, the call takes that provider's default model at low",
      voicePick: haiku,
      home: pick("antigravity", "gemini-flash"),
      input: {},
      turn: pick("antigravity", "gemini-pro", "low"),
      gate: "claudeAgent",
    },
    {
      when: "the pick is not Claude and Home is, the call takes Claude's voice default",
      voicePick: flash,
      home: homeOnMmp,
      input: {},
      turn: pick("claudeAgent_claude_mmp", "claude-opus-5-5", "low"),
      gate: "claudeAgent_claude_mmp",
    },
    {
      when: "neither is Claude, the server picks the gate",
      voicePick: flash,
      home: null,
      input: {},
      turn: flash,
      gate: undefined,
    },
  ])("when $when", ({ voicePick, home, input, turn, gate }) => {
    expect(voiceCallInstances(voicePick, home, config(input), voice)).toEqual({ turn, gate });
  });
});
