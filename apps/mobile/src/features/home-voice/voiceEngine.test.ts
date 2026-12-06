import { expect, it, vi } from "vite-plus/test";

import { DEFAULT_VOICE_TUNING, paradeeVoice, voiceSpeechConfig, voiceTuning } from "./voiceEngine";

vi.mock("react-native", () => ({ Platform: { OS: "ios", Version: "26.0" } }));
vi.mock("../../../modules/t3-voice-mode", () => ({ voiceEngine: null }));

it("holds stored tuning within the sliders' range and fills missing values with defaults", () => {
  expect(voiceTuning({ minSpeechMs: 2_000, minSilenceMs: 0, turnWaitMs: 99_000 })).toEqual({
    minSpeechMs: 1_000,
    minSilenceMs: 200,
    turnWaitMs: 4_000,
    sendScore: DEFAULT_VOICE_TUNING.sendScore,
  });
});

it("gives the turn the stored send score", () => {
  expect(voiceSpeechConfig(voiceTuning({ sendScore: 0.93 })).sendScore).toBe(0.93);
});

it("keeps a stored Paradee voice and reads one that no longer exists as Heart", () => {
  expect(paradeeVoice("bm_fable")).toBe("bm_fable");
  expect(paradeeVoice("am_michael")).toBe("af_heart");
  expect(paradeeVoice(undefined)).toBe("af_heart");
});
