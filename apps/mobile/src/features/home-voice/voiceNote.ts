import { withoutEndCall } from "./endCall";
import { speechChunks } from "./speakable";

/** Opens the agent's note on what Amar heard; the transcript hides it from him. */
export const VOICE_NOTE = "[Voice note]";

const QUOTED_WORDS = 8;

/** A reply split after its first `heard` chunks. */
export function heardSplit(
  text: string,
  heard: number,
): { readonly heard: string; readonly unheard: string } {
  const chunks = speechChunks(withoutEndCall(text));
  return { heard: chunks.slice(0, heard).join(" "), unheard: chunks.slice(heard).join(" ") };
}

/**
 * One line telling the agent which of its replies Amar missed, what he said over it that didn't
 * stop it, and which tool calls a reply he stopped by talking had already made or had held back; null
 * when there is none of these.
 */
export function voiceNote(
  cuts: ReadonlyArray<{ readonly text: string; readonly heard: number }>,
  asides: ReadonlyArray<string> = [],
  sentBefore: ReadonlyArray<string> = [],
  heldBack: ReadonlyArray<string> = [],
): string | null {
  if (cuts.length === 0 && asides.length === 0 && sentBefore.length === 0 && heldBack.length === 0)
    return null;
  const missed = cuts.map((cut) => {
    const split = heardSplit(cut.text, cut.heard);
    const heard = words(split.heard);
    if (heard.length === 0) {
      const opening = words(split.unheard).slice(0, QUOTED_WORDS).join(" ");
      // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to the voice agent, which reads English
      return `Amar didn't hear your reply that starts "${opening}…".`;
    }
    const end = heard.slice(-QUOTED_WORDS).join(" ");
    // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to the voice agent, which reads English
    return `Amar heard your reply only up to "…${end}"; the rest didn't play.`;
  });
  const said = asides.map((aside) => `While you talked, Amar said "${aside}" and you kept going.`);
  const stopped =
    sentBefore.length === 0 && heldBack.length === 0
      ? []
      : [
          [
            "Amar kept talking before your reply to his line finished, so it was stopped",
            sentBefore.length === 0
              ? ""
              : `, but that turn had already called ${sentBefore.join(", then ")}`,
            heldBack.length === 0
              ? ""
              : `. Its ${heldBack.join(", then ")} was held while he spoke and never reached Home`,
            ".",
          ].join(""),
        ];
  return `${VOICE_NOTE} ${[...stopped, ...said, ...missed].join(" ")}`;
}

/** Amar's line as he said it, without a note the phone added for the agent. */
export function withoutVoiceNote(text: string): string {
  if (!text.startsWith(VOICE_NOTE)) return text;
  const blank = text.indexOf("\n\n");
  return blank === -1 ? "" : text.slice(blank + 2).trim();
}

function words(text: string): ReadonlyArray<string> {
  return text.split(/\s+/).filter((word) => word !== "");
}
