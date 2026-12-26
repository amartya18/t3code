import { homeRowParts, type homeRowSummary } from "@t3tools/client-runtime/state/home-row";
import { formatWorkingDurationLabel } from "@t3tools/client-runtime/state/models";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";

export function homeRowDetail(
  summary: ReturnType<typeof homeRowSummary>,
  elapsedMs: number,
  resolve: MessageResolver = m,
) {
  const { status, since } = summary;
  const start = Date.parse(since ?? "");
  const age =
    since && Number.isFinite(start)
      ? elapsedMs < 60_000
        ? formatWorkingDurationLabel(elapsedMs, resolve)
        : formatCompactRelativeTime(since, resolve, start + elapsedMs)
      : "";
  const parts = homeRowParts(summary, age, resolve);
  if (parts.length) return parts.map((part) => part.text).join(" · ");
  return status === "offline" ? resolve(msg("Not connected")) : resolve(msg("Open Home"));
}
