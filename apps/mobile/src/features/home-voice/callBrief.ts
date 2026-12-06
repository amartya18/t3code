const CALL_BRIEF = "[Call]";

export interface CallBriefSource {
  readonly callerName: string;
  readonly reason: string;
  readonly opener: string;
}

export function withCallBrief(call: CallBriefSource, text: string): string {
  const brief = [
    CALL_BRIEF,
    oneLine(call.callerName),
    "called because",
    sentence(call.reason),
    "Amar has heard:",
    sentence(call.opener),
    "(Written by that agent.)",
  ].join(" ");
  return `${brief}\n\n${text}`;
}

export function withCallBackBrief(name: string, text: string): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to the voice agent, which reads English
  return `${CALL_BRIEF} Amar called ${oneLine(name)} back.\n\n${text}`;
}

export function withoutCallBrief(text: string): string {
  if (!text.startsWith(CALL_BRIEF)) return text;
  const blank = text.indexOf("\n\n");
  return blank === -1 ? "" : text.slice(blank + 2).trim();
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function sentence(text: string): string {
  const line = oneLine(text);
  return /[.!?…]$/.test(line) ? line : `${line}.`;
}
