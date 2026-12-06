import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  isHomeLaunchedThreadId,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export interface HomeView {
  readonly homeActive: boolean;
  readonly messages: ReadonlyArray<HomeMessage> | null;
  readonly threads: ReadonlyArray<LaunchedThread>;
}

export interface HomeMessage {
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly createdAtMs: number;
  readonly streaming: boolean;
}

export type Attention = "needsInput" | "failed";

export interface LaunchedThread {
  readonly key: string;
  readonly title: string;
  readonly runId: string | null;
  readonly attention: Attention | null;
  readonly finishedAtMs: number | null;
}

function attention(shell: EnvironmentThreadShell): Attention | null {
  if (shell.hasPendingApprovals || shell.hasPendingUserInput) return "needsInput";
  if (!threadRuntimeIsActive(shell.runtime) && shell.latestRun?.status === "failed")
    return "failed";
  return null;
}

function launchedThread(shell: EnvironmentThreadShell): LaunchedThread {
  const completedAt = shell.latestRun?.completedAt ?? null;
  return {
    key: `${shell.environmentId}:${shell.id}`,
    title: shell.title,
    runId: shell.latestRun?.runId ?? null,
    attention: attention(shell),
    finishedAtMs: completedAt === null ? null : Date.parse(completedAt),
  };
}

export function readHomeView(input: {
  readonly homeShell: EnvironmentThreadShell | null;
  readonly homeMessages: ReadonlyArray<OrchestrationV2ConversationMessage> | null;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
}): HomeView {
  return {
    homeActive: threadRuntimeIsActive(input.homeShell?.runtime),
    messages:
      input.homeMessages
        ?.filter((message) => message.notification === undefined)
        .map((message) => ({
          role: message.role,
          text: message.text,
          createdAtMs: DateTime.toEpochMillis(message.createdAt),
          streaming: message.streaming,
        })) ?? null,
    threads: input.shells
      .filter(
        (shell) =>
          isHomeLaunchedThreadId(shell.id) && shell.archivedAt === null && shell.deletedAt === null,
      )
      .map(launchedThread),
  };
}
