const MARKER = /\s*`?\[end call\]`?/gi;
const TRAILING_MARKER = /`?\[end call\]`?\s*$/i;

export function endsCall(reply: string): boolean {
  return TRAILING_MARKER.test(reply);
}

export function withoutEndCall(reply: string): string {
  return reply.replace(MARKER, "");
}

export function hasWords(reply: string): boolean {
  return /\w/.test(withoutEndCall(reply));
}
