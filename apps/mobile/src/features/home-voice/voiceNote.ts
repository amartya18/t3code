import { withoutEndCall } from "./endCall";
import { speechChunks } from "./speakable";

const VOICE_NOTE = "[Voice note]";

const QUOTED_WORDS = 8;

export function heardSplit(
  text: string,
  heard: number,
): { readonly heard: string; readonly unheard: string } {
  const chunks = speechChunks(withoutEndCall(text));
  return { heard: chunks.slice(0, heard).join(" "), unheard: chunks.slice(heard).join(" ") };
}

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

export function withoutVoiceNote(text: string): string {
  if (!text.startsWith(VOICE_NOTE)) return text;
  const blank = text.indexOf("\n\n");
  return blank === -1 ? "" : text.slice(blank + 2).trim();
}

function words(text: string): ReadonlyArray<string> {
  return text.split(/\s+/).filter((word) => word !== "");
}
