import {
  rollUpHomeAttention,
  type HomeChildren,
} from "@t3tools/client-runtime/state/home-children";
import {
  resolveThreadWorkingStartedAt,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { msg, part, plural } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { resolveHomeRowStatus, resolveThreadLastVisitedAt } from "../Sidebar.logic";

export function homeRowSummary(
  thread: EnvironmentThreadShell | null,
  children: HomeChildren,
  localLastVisitedAt: string | undefined,
  offline: boolean,
) {
  const own = thread ? resolveThreadListStatus(thread) : "ready";
  const { needsYou, running, recent } = children;
  const attention =
    rollUpHomeAttention(needsYou.map((child) => child.need)) ?? (running.length ? "working" : null);
  const visited = resolveThreadLastVisitedAt(thread?.lastVisitedAt, localLastVisitedAt);
  const rolled = resolveHomeRowStatus(own, attention);
  const status: ThreadListStatus | "done" =
    offline || own === "offline"
      ? "offline"
      : rolled === "ready" &&
          thread &&
          hasUnseenCompletion({ latestRun: thread.latestRun, lastVisitedAt: visited })
        ? "done"
        : rolled;

  const visitedMs = Math.max(thread?.opens?.openedAt ?? 0, visited ? Date.parse(visited) : 0);
  let failed = 0;
  let finished = 0;
  for (const child of recent) {
    if (!visitedMs || Date.parse(child.since) <= visitedMs) break;
    if (child.state === "failed") failed++;
    else finished++;
  }

  const counts = { status, own, needs: needsYou.length, running: running.length, failed, finished };
  const environmentId = thread?.environmentId;
  if (status === "offline") return { ...counts, since: thread?.updatedAt, environmentId };
  if (own === "input") return { ...counts, since: thread?.pendingUserInputAt, environmentId };
  const oldest = needsYou[0];
  if (status === "input" && oldest) {
    const since = needsYou.every((child) => child.askedAt) ? oldest.askedAt : null;
    return { ...counts, since, environmentId: oldest.ref.environmentId };
  }
  if (status === "approval" || running.length || failed || finished || !thread) {
    return { ...counts, since: null, environmentId };
  }
  const since =
    status === "working"
      ? resolveThreadWorkingStartedAt(thread)
      : status === "done"
        ? thread.latestRun?.completedAt
        : thread.updatedAt;
  return { ...counts, since, environmentId };
}

type Part = {
  text: string;
  short?: string;
  drop?: "running" | "wait";
  count?: number;
  failed?: boolean;
};

export function homeRowLines(
  summary: ReturnType<typeof homeRowSummary>,
  age: string,
  here: boolean,
  resolve: MessageResolver = m,
) {
  const { status, own, needs, running, failed, finished } = summary;
  const parts: Part[] = [];
  if (status === "offline") {
    if (age) parts.push({ text: resolve(msg`Last active ${{ age }} ago`) });
  } else {
    const ownAsks = own === "input" || own === "approval";
    if (own === "input") {
      const short = resolve(msg("Home asked"));
      parts.push({
        text: age ? resolve(msg`Home asked ${{ age }} ago`) : short,
        short,
        drop: "wait",
      });
    } else if (own === "approval") {
      parts.push({ text: resolve(msg("Home needs approval")) });
    }
    if (needs === 1 && !ownAsks && age) {
      parts.push({
        text: resolve(msg`Asked ${{ age }} ago`),
        short: resolve(msg`Asked ${{ age }}`),
        drop: "wait",
      });
    } else if (needs) {
      const text = ownAsks
        ? resolve(
            msg`${plural({ count: needs }, { one: part`${{ count: needs }} more needs you`, other: part`${{ count: needs }} more need you` })}`,
          )
        : resolve(
            msg`${plural({ count: needs }, { one: part`${{ count: needs }} needs you`, other: part`${{ count: needs }} need you` })}`,
          );
      parts.push({ text, count: needs });
      if (!ownAsks && age)
        parts.push({
          text: resolve(msg`oldest ${{ age }} ago`),
          short: resolve(msg`oldest ${{ age }}`),
          drop: "wait",
        });
    }
    if (failed)
      parts.push({ text: resolve(msg`${{ count: failed }} failed`), failed: true, count: failed });
    if (running) parts.push({ text: resolve(msg`${{ count: running }} running`), drop: "running" });
    if (!needs && !running && finished)
      parts.push({ text: resolve(msg`${{ count: finished }} finished`) });
    if (!parts.length && age) {
      if (status === "working") parts.push({ text: resolve(msg`Started ${{ age }} ago`) });
      else if (status === "done") parts.push({ text: resolve(msg`Finished ${{ age }} ago`) });
      else if (status !== "ready") parts.push({ text: resolve(msg`Last active ${{ age }} ago`) });
      else parts.push({ text: resolve(msg`Idle ${{ age }}`) });
    }
  }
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
