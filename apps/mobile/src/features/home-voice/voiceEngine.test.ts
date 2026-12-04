import { expect, it, vi } from "vite-plus/test";

import { DEFAULT_VOICE_TUNING, paradeeVoice, voiceSpeechConfig, voiceTuning } from "./voiceEngine";

vi.mock("react-native", () => ({ Platform: { OS: "ios", Version: "26.0" } }));
vi.mock("../../../modules/t3-voice-mode", () => ({ voiceEngine: null }));

it("holds a stored minimum speech above 1 s at the slider's maximum", () => {
  expect(voiceTuning({ minSpeechMs: 2_000 }).minSpeechMs).toBe(1_000);
});

it("takes the defaults back when the sliders are reset", () => {
  expect(
    voiceTuning({
      minSpeechMs: undefined,
      minSilenceMs: undefined,
      turnWaitMs: undefined,
      sendScore: undefined,
    }),
  ).toEqual(DEFAULT_VOICE_TUNING);
  expect(DEFAULT_VOICE_TUNING).toMatchObject({ turnWaitMs: 1_000, sendScore: 0.85 });
});

it("lifts stored tuning below the sliders' range to their minimum and fills missing values with defaults", () => {
  expect(voiceTuning({ minSilenceMs: 0, turnWaitMs: 99_000 })).toEqual({
    minSpeechMs: DEFAULT_VOICE_TUNING.minSpeechMs,
    minSilenceMs: 200,
    turnWaitMs: 4_000,
    sendScore: DEFAULT_VOICE_TUNING.sendScore,
  });
});

it("keeps the Smart Turn send score within the slider's range", () => {
  expect(voiceTuning({ sendScore: 0.7 }).sendScore).toBe(0.7);
  expect(voiceTuning({ sendScore: 0.2 }).sendScore).toBe(0.5);
  expect(voiceTuning({ sendScore: 1.5 }).sendScore).toBe(0.95);
});

it("gives the turn the stored send score", () => {
  expect(voiceSpeechConfig(voiceTuning({ sendScore: 0.93 })).sendScore).toBe(0.93);
});

it("keeps a stored Paradee voice and reads one that no longer exists as Heart", () => {
  expect(paradeeVoice("bm_fable")).toBe("bm_fable");
  expect(paradeeVoice("am_michael")).toBe("af_heart");
  expect(paradeeVoice(undefined)).toBe("af_heart");
});
