const CALL_BRIEF = "[Call]";

export interface CallBriefSource {
  readonly callerName: string;
  readonly reason: string;
  readonly opener: string;
}

/** What the voice agent learns about an agent's call, ahead of Amar's first line in it. */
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
