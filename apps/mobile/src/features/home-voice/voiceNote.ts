import { withoutEndCall } from "./endCall";
import { speechChunks } from "./speakable";

const VOICE_NOTE = "[Voice note]";
const CALL_BRIEF = "[Call]";
const NOTES = /^(?:\[(?:Voice note|Call)\][^]*?(?:\n\n|$))+/;

const QUOTED_WORDS = 8;

interface Cut {
  readonly text: string;
  readonly heard: number;
}

interface StoppedRun {
  readonly tools: ReadonlyArray<string>;
  readonly held: ReadonlyArray<string>;
}

export function heardSplit(
  text: string,
  heard: number,
): { readonly heard: string; readonly unheard: string } {
  const chunks = speechChunks(withoutEndCall(text));
  return { heard: chunks.slice(0, heard).join(" "), unheard: chunks.slice(heard).join(" ") };
}

export function voiceNote(
  cuts: ReadonlyArray<Cut>,
  asides: ReadonlyArray<string>,
  stopped: StoppedRun,
): string | null {
  const parts = [
    ...stoppedRun(stopped),
    ...asides.map((aside) => `While you talked, Amar said "${aside}" and you kept going.`),
    ...cuts.map(missed),
  ];
  return parts.length === 0 ? null : `${VOICE_NOTE} ${parts.join(" ")}`;
}

function missed(cut: Cut): string {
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
}

function stoppedRun(run: StoppedRun): ReadonlyArray<string> {
  const called = run.tools.join(", then ");
  const held = run.held.join(", then ");
  if (called === "" && held === "") return [];
  const did = called === "" ? "" : `, but that turn had already called ${called}`;
  const kept = held === "" ? "" : `. Its ${held} was held while he spoke and never went out`;
  return [
    `Amar kept talking before your reply to his line finished, so it was stopped${did}${kept}.`,
  ];
}

export function calledBrief(caller: string, reason: string, opener: string): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to the voice agent, which reads English
  return `${CALL_BRIEF} ${caller} called because ${sentence(reason)} Amar has heard: ${sentence(opener)} (Written by that agent.)`;
}

export function calledBackBrief(name: string): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to the voice agent, which reads English
  return `${CALL_BRIEF} Amar called ${name} back.`;
}

export function withoutVoiceNotes(text: string): string {
  return text.replace(NOTES, "").trim();
}

function sentence(text: string): string {
  return text.replace(/\s+/g, " ").replace(/[^.!?…]$/, "$&.");
}

function words(text: string): ReadonlyArray<string> {
  return text.split(/\s+/).filter((word) => word !== "");
}
