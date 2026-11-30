import type { AgentReply } from "./voiceSpeech";

const MARKER = /\s*`?\[end call\]`?/gi;
const TRAILING_MARKER = /`?\[end call\]`?\s*$/i;

/** Whether the agent asked to hang up: its marker counts only as the last thing in the reply. */
export function endsCall(reply: string): boolean {
  return TRAILING_MARKER.test(reply);
}

/** The reply as Amar reads and hears it. */
export function withoutEndCall(reply: string): string {
  return reply.replace(MARKER, "");
}

/** The newest reply when it is finished and ends with the marker: the agent decides when the call ends. */
export function goodbyeReply(replies: ReadonlyArray<AgentReply>): string | null {
  const newest = replies.at(-1);
  if (newest === undefined || newest.streaming || !endsCall(newest.text)) return null;
  return newest.id;
}
