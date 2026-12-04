import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  isHomeLaunchedThreadId,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

/** What the voice session reads from Home: its messages and the threads it launched. */
export interface HomeView {
  readonly homeActive: boolean;
  readonly homeNeedsInput: boolean;
  /** Null while Home's thread detail is loading. */
  readonly messages: ReadonlyArray<HomeMessage> | null;
  readonly threads: ReadonlyArray<LaunchedThread>;
}

export interface HomeMessage {
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly createdAtMs: number;
  readonly streaming: boolean;
  /** The thread whose agent sent this message to Home, such as the voice thread. */
  readonly senderThreadId: string | null;
}

export type LaunchedThreadState =
  | "needsInput"
  | "running"
  | "waiting"
  | "failed"
  | "finished"
  | "idle";

export interface LaunchedThread {
  readonly key: string;
  readonly title: string;
  readonly runId: string | null;
  readonly state: LaunchedThreadState;
  readonly finishedAtMs: number | null;
}

function launchedThreadState(shell: EnvironmentThreadShell): LaunchedThreadState {
  if (shell.hasPendingApprovals || shell.hasPendingUserInput) return "needsInput";
  if (threadRuntimeIsActive(shell.runtime)) {
    return shell.runtime?.status === "waiting" || shell.runtime?.status === "queued"
      ? "waiting"
      : "running";
  }
  if (shell.latestRun?.status === "failed") return "failed";
  if (shell.latestRun?.status === "completed") return "finished";
  return "idle";
}

function launchedThread(shell: EnvironmentThreadShell): LaunchedThread {
  const completedAt = shell.latestRun?.completedAt ?? null;
  return {
    key: `${shell.environmentId}:${shell.id}`,
    title: shell.title,
    runId: shell.latestRun?.runId ?? null,
    state: launchedThreadState(shell),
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
    homeNeedsInput:
      input.homeShell?.hasPendingApprovals === true ||
      input.homeShell?.hasPendingUserInput === true,
    messages:
      input.homeMessages
        ?.filter((message) => message.notification === undefined)
        .map((message) => ({
          role: message.role,
          text: message.text,
          createdAtMs: DateTime.toEpochMillis(message.createdAt),
          streaming: message.streaming,
          senderThreadId: message.senderThreadId ?? null,
        })) ?? null,
    threads: input.shells
      .filter(
        (shell) =>
          isHomeLaunchedThreadId(shell.id) && shell.archivedAt === null && shell.deletedAt === null,
      )
      .map(launchedThread),
  };
}
