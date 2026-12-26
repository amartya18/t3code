import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { isHomeLaunchedThreadId } from "@t3tools/contracts/home";
import { type OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

export interface HomeView {
  readonly active: boolean;
  readonly replies: ReadonlyArray<HomeReply> | null;
  readonly alerts: ReadonlyArray<HomeAlert>;
}

export interface HomeReply {
  readonly text: string;
  readonly createdAtMs: number;
  readonly streaming: boolean;
}

export interface HomeAlert {
  readonly key: string;
  readonly kind: "needsInput" | "failed";
  readonly title: string;
  readonly completedAtMs: number | null;
}

function alertOf(shell: EnvironmentThreadShell): HomeAlert | [] {
  const { latestRun } = shell;
  const needsInput = shell.hasPendingApprovals || shell.hasPendingUserInput;
  const failed = latestRun?.status === "failed" && !threadRuntimeIsActive(shell.runtime);
  if (!needsInput && !failed) return [];
  const kind = needsInput ? "needsInput" : "failed";
  return {
    key: `${kind}:${shell.environmentId}:${shell.id}:${latestRun?.runId}`,
    kind,
    title: shell.title,
    completedAtMs: latestRun?.completedAt ? Date.parse(latestRun.completedAt) : null,
  };
}

export function readHomeView(input: {
  readonly homeShell: Pick<EnvironmentThreadShell, "runtime"> | null;
  readonly homeMessages: ReadonlyArray<OrchestrationV2ConversationMessage> | null;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
}): HomeView {
  return {
    active: threadRuntimeIsActive(input.homeShell?.runtime),
    replies:
      input.homeMessages?.flatMap((message) =>
        message.role === "assistant" && message.notification === undefined
          ? {
              text: message.text,
              createdAtMs: DateTime.toEpochMillis(message.createdAt),
              streaming: message.streaming,
            }
          : [],
      ) ?? null,
    alerts: input.shells
      .filter(
        (shell) =>
          isHomeLaunchedThreadId(shell.id) && shell.archivedAt === null && shell.deletedAt === null,
      )
      .flatMap(alertOf),
  };
}
