import type { HomeChildren } from "@t3tools/client-runtime/state/home-children";
import {
  homeRowParts,
  homeRowSummary as summarizeHome,
} from "@t3tools/client-runtime/state/home-row";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";

export function homeRowSummary(
  thread: EnvironmentThreadShell | null,
  children: HomeChildren,
  localLastVisitedAt: string | undefined,
  offline: boolean,
) {
  const visited = resolveThreadLastVisitedAt(thread?.lastVisitedAt, localLastVisitedAt);
  return summarizeHome(thread, children, offline, visited);
}

export function homeRowLines(
  summary: ReturnType<typeof homeRowSummary>,
  age: string,
  here: boolean,
  resolve: MessageResolver = m,
) {
  const parts = homeRowParts(summary, age, resolve);
  if (here) parts.unshift({ text: resolve(msg("This device")) });
  const lines = [{ key: "full", parts }];
  let line = parts;
  for (const item of parts.toReversed()) {
    if (!item.drop) continue;
    const short = item.short;
    if (short && short !== item.text) {
      lines.push({
        key: "short",
        parts: line.map((p) => (p === item ? { ...p, text: short } : p)),
      });
    }
    if (line.length === 1) continue;
    line = line.filter((p) => p !== item);
    lines.push({ key: item.drop, parts: line });
  }
  if (line.some((item) => item.count)) {
    lines.push({
      key: "compact",
      parts: line.filter((item) => item.count || (here && item === parts[0])),
    });
  }
  return lines;
}
