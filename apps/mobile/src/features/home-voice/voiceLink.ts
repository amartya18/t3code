/** The link to the voice thread's server; `told` once Amar heard that it dropped. */
export type VoiceLink =
  | { readonly kind: "online" }
  | { readonly kind: "lost"; readonly atMs: number }
  | { readonly kind: "told" };

/** A line the phone speaks itself, not the agent: no transcript line, no progress. */
export interface Notice {
  readonly id: string;
  readonly text: string;
}

export interface LinkState {
  readonly link: VoiceLink;
  /** Notices waiting, like replies, for Amar's turn to end. */
  readonly notices: ReadonlyArray<Notice>;
}

export const LINK_ONLINE: VoiceLink = { kind: "online" };

/** A blip shorter than this reconnects before Amar would notice the silence. */
const LINK_LOST_MS = 3_000;
const LINK_LOST = "I've lost the connection to the server.";
const LINK_BACK = "I'm back online.";

/** Tells Amar once the server has been gone a while, and again only when it comes back. */
export function onConnection<S extends LinkState>(state: S, online: boolean, atMs: number): S {
  const { link } = state;
  if (!online) return link.kind === "online" ? { ...state, link: { kind: "lost", atMs } } : state;
  if (link.kind === "online") return state;
  if (link.kind === "lost") return { ...state, link: { kind: "online" } };
  const unsaid = state.notices.filter((notice) => notice.text !== LINK_LOST);
  return {
    ...state,
    link: { kind: "online" },
    notices:
      unsaid.length < state.notices.length
        ? unsaid
        : [...state.notices, { id: `notice:${atMs}`, text: LINK_BACK }],
  };
}

/** Due once the link has been down a while; the caller holds it while the voice can't speak. */
export function noticeLinkLost<S extends LinkState>(state: S, atMs: number): S {
  const { link } = state;
  if (link.kind !== "lost" || atMs - link.atMs < LINK_LOST_MS) return state;
  return {
    ...state,
    link: { kind: "told" },
    notices: [...state.notices, { id: `notice:${atMs}`, text: LINK_LOST }],
  };
}
