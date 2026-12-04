import type { AgentReply } from "./voiceSpeech";

const MARKER = /\s*`?\[end call\]`?/gi;
const TRAILING_MARKER = /`?\[end call\]`?\s*$/i;

export function endsCall(reply: string): boolean {
  return TRAILING_MARKER.test(reply);
}

export function withoutEndCall(reply: string): string {
  return reply.replace(MARKER, "");
}

export function goodbyeReply(replies: ReadonlyArray<AgentReply>): string | null {
  const newest = replies.at(-1);
  if (newest === undefined || newest.streaming || !endsCall(newest.text)) return null;
  return newest.id;
}
