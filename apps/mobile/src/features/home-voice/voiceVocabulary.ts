import type { VoiceVocabularyTerm } from "../../../modules/t3-voice-mode";

/** Close enough for "T three" or "P stack", too far for plain "laptop" or "stack". */
const STRICT = 0.85;

/** Only rare names and phrases Parakeet misses: each entry pulls recognition toward itself, so common words would be misheard. */
export const VOICE_VOCABULARY: ReadonlyArray<VoiceVocabularyTerm> = [
  { text: "T3", aliases: ["T three", "tee three"], minSimilarity: STRICT },
  { text: "laptop13", aliases: ["laptop thirteen"], minSimilarity: STRICT },
  { text: "pstack", aliases: ["P stack", "pee stack"], minSimilarity: STRICT },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- a phrase for speech recognition, never shown
  { text: "ask Home", aliases: ["ass home", "asshole", "ask hole"], minSimilarity: STRICT },
];
