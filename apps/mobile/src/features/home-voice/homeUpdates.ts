import type { HomeAlert, HomeView } from "./homeView";

export const HOME_UPDATE = "[Home update]";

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

export function renderHomeUpdate(update: HomeUpdate): string {
  switch (update.kind) {
    case "reply":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to the voice agent, which matches this English
      return `[Home update] Home replied: ${update.text}`;
    case "needsInput":
      return `[Home update] "${update.title}" needs you.`;
    case "failed":
      return `[Home update] "${update.title}" failed.`;
  }
}
