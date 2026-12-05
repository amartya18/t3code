import { expect, it } from "vite-plus/test";

import { VOICE_VOCABULARY } from "./voiceVocabulary";

it("hears Home and thread where Parakeet heard whom and threat", () => {
  const aliases = new Map(VOICE_VOCABULARY.map((term) => [term.text, term.aliases]));
  expect(aliases.get("Home")).toEqual(["whom"]);
  expect(aliases.get("thread")).toEqual(["threat"]);
  expect(aliases.has("Orchestrator")).toBe(false);
});
