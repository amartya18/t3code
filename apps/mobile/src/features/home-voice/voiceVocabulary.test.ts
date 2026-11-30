import { expect, it } from "vite-plus/test";

import { VOICE_VOCABULARY } from "./voiceVocabulary";

it("never lists a common word on its own, which would pull ordinary speech toward it", () => {
  const terms = VOICE_VOCABULARY.map((term) => term.text.toLowerCase());
  expect(terms).toContain("ask home");
  expect(terms).not.toContain("home");
});
