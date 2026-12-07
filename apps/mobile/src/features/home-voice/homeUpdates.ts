import type { HomeAlert, HomeView } from "./homeView";

export type HomeUpdate =
  | { readonly kind: "reply"; readonly text: string }
  | { readonly kind: HomeAlert["kind"]; readonly title: string };

export interface HomeUpdateCursor {
  readonly startedAtMs: number;
  readonly newestReplyMs: number;
  readonly seenAlerts: ReadonlySet<string>;
}

export function startHomeUpdateCursor(view: HomeView, nowMs: number): HomeUpdateCursor {
  return {
    startedAtMs: nowMs,
    newestReplyMs:
      view.replies === null ? nowMs : Math.max(0, ...view.replies.map((r) => r.createdAtMs)),
    seenAlerts: new Set(view.alerts.map((alert) => alert.key)),
  };
}

export function diffHomeUpdates(
  view: HomeView,
  cursor: HomeUpdateCursor,
): { readonly updates: ReadonlyArray<HomeUpdate>; readonly cursor: HomeUpdateCursor } {
  const unseen = view.replies?.filter((r) => r.createdAtMs > cursor.newestReplyMs) ?? [];
  const replies = view.active || unseen.some((reply) => reply.streaming) ? [] : unseen;
  const alerts = view.alerts.filter(
    ({ key, kind, completedAtMs }) =>
      !cursor.seenAlerts.has(key) &&
      !(kind === "failed" && completedAtMs !== null && completedAtMs < cursor.startedAtMs),
  );
  if (replies.length === 0 && alerts.length === 0) return { updates: [], cursor };
  return {
    updates: [
      ...replies.flatMap(({ text }) =>
        text.trim() === "" ? [] : { kind: "reply" as const, text },
      ),
      ...alerts,
    ],
    cursor: {
      ...cursor,
      newestReplyMs: Math.max(cursor.newestReplyMs, ...replies.map((r) => r.createdAtMs)),
      seenAlerts: new Set([...cursor.seenAlerts, ...alerts.map((alert) => alert.key)]),
    },
  };
}

export function renderPeerUpdate(peerName: string, update: HomeUpdate): string {
  const label = `[${peerName} update]`;
  switch (update.kind) {
    case "reply":
      return `${label} ${peerName} replied: ${update.text}`;
    case "needsInput":
      return `${label} "${update.title}" needs you.`;
    case "failed":
      return `${label} "${update.title}" failed.`;
  }
}

const PEER_UPDATE = /^\[([^\]\n]+) update\] (\1 replied:)?([^]*)/;

export function readPeerUpdate(text: string) {
  const [, name, replied, note] = PEER_UPDATE.exec(text) ?? [];
  if (name === undefined || note === undefined) return null;
  return replied === undefined
    ? { kind: "peerNote" as const, name, text: note.trim() }
    : { kind: "peerReply" as const, name };
}
