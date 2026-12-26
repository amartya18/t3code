/** Where an agent's threads stand, shared by Home's watcher and its status read. */
import {
  isLiveSubagentShell,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  type AgentStatusChild,
  type AgentStatusChildren,
  type AgentStatusKind,
  type FleetRequestReadResult,
  type HomeWatchEvent,
} from "@t3tools/contracts/home";
import {
  type EnvironmentId,
  type RunId,
  RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestratorMcpThreadListItem } from "@t3tools/contracts/orchestratorMcp";
import {
  type ProviderApprovalDecision,
  ProviderRequestKind,
} from "@t3tools/contracts/providerPolicy";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { isSilentRunForShell } from "../orchestration-v2/ProjectionStore.ts";
import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

const REPLY_PREVIEW_LENGTH = 300;
/** A watch report quotes a reply whole up to this, else its start and its end, where an ask usually is. */
const REPORT_REPLY_LENGTH = 1_000;
const REPORT_REPLY_HEAD = 300;
const REPORT_REPLY_TAIL = 600;
const ASK_LENGTH = 4_000;
/** A `full` reply stops here, the most `t3_thread_read` returns of one item. */
const FULL_REPLY_LENGTH = 20_000;
/** Failed and finished threads past this many, newest first, are left out. */
const RECENT_LIMIT = 5;

type AttentionKind = Extract<HomeWatchEvent["kind"], "approval" | "question" | "failed">;
type PendingRequest = NonNullable<OrchestratorMcpThreadListItem["pendingRequest"]>;

export function pendingRequestOf(shell: OrchestrationV2ThreadShell): PendingRequest | null {
  const request = shell.pendingRuntimeRequest;
  if (request === null || request.kind === "auth_refresh") return null;
  return { requestId: request.id, kind: request.kind === "user_input" ? "question" : "approval" };
}

export function attentionFrom(thread: {
  readonly pendingRequest?: PendingRequest | null | undefined;
  readonly status: string;
  readonly latestRunId: RunId | null;
}): {
  readonly kind: AttentionKind;
  readonly key: string;
  readonly requestId?: RuntimeRequestId;
} | null {
  const request = thread.pendingRequest;
  if (request != null)
    return {
      kind: request.kind,
      key: `request:${request.requestId}`,
      requestId: request.requestId,
    };
  if (thread.status === "failed") return { kind: "failed", key: `failed:${thread.latestRunId}` };
  return null;
}

export const attentionOf = (shell: OrchestrationV2ThreadShell) =>
  attentionFrom({ ...shell, pendingRequest: pendingRequestOf(shell) });

const isApprovalKind = Schema.is(ProviderRequestKind);

type CardItem = Extract<OrchestrationV2TurnItem, { type: "secret_request" | "link_request" }>;

const askedAt = (card: CardItem) => card.startedAt ?? card.updatedAt;

/**
 * The shell's rule for a card that waits on the user: a secret card while its run is live, a link
 * card until the user writes or a run asked for after it completes.
 */
const cardWaits = (
  card: CardItem,
  shell: OrchestrationV2ThreadShell,
  latestCompletedRunAt: DateTime.Utc | null,
) => {
  if (card.status !== "waiting" || card.nodeId === null) return false;
  if (card.type === "secret_request")
    return card.runId !== null && card.runId === shell.activeRunId;
  const after = (at: DateTime.Utc | null | undefined) =>
    at != null && DateTime.isGreaterThan(at, askedAt(card));
  return !after(shell.latestUserAuthoredMessageAt) && !after(latestCompletedRunAt);
};

/** When the latest run completed since `since` was asked for, leaving out T3's idle compactions as the shell does. */
const latestCompletedRunSince = Effect.fn("agentStatus.latestCompletedRunSince")(function* (
  threads: Pick<ThreadManagementService.ThreadManagementService["Service"], "getThreadRecords">,
  threadId: ThreadId,
  since: DateTime.Utc,
) {
  const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
    runStatuses: ["completed"],
  });
  const later = runs.filter((run) => DateTime.isGreaterThan(run.requestedAt, since));
  if (later.length === 0) return null;
  const records = yield* threads.getThreadRecords(threadId, ["messages", "turnItems"], {
    messageIds: later.map((run) => run.userMessageId),
    turnItemRunIds: later.map((run) => run.id),
    turnItemTypes: ["compaction"],
  });
  return later
    .filter((run) => !isSilentRunForShell(run, records))
    .reduce<DateTime.Utc | null>(
      (latest, run) => (latest === null ? run.requestedAt : DateTime.max(latest, run.requestedAt)),
      null,
    );
});

type PendingAsk = Omit<PendingRequest, "kind"> & {
  readonly kind: PendingRequest["kind"] | "card";
};

/** Every question, approval and card a thread here waits on; its shell names only one. */
export const readPendingAsks = Effect.fn("agentStatus.readPendingAsks")(function* (
  threads: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    "getThreadRecords" | "getThreadShell"
  >,
  threadId: ThreadId,
) {
  const { runtimeRequests, turnItems } = yield* threads.getThreadRecords(
    threadId,
    ["runtimeRequests", "turnItems"],
    { turnItemTypes: ["secret_request", "link_request"] },
  );
  const shell = yield* threads.getThreadShell(threadId);
  const requests = runtimeRequests.flatMap((request): Array<PendingAsk> => {
    if (request.status !== "pending") return [];
    if (request.kind === "user_input") return [{ requestId: request.id, kind: "question" }];
    return isApprovalKind(request.kind) ? [{ requestId: request.id, kind: "approval" }] : [];
  });
  if (shell === null) return requests;
  const cards = turnItems.filter(
    (item): item is CardItem => item.type === "secret_request" || item.type === "link_request",
  );
  const firstLinkAskedAt = cards
    .flatMap((card) =>
      card.type === "link_request" && card.status === "waiting" ? [askedAt(card)] : [],
    )
    .reduce<DateTime.Utc | null>(
      (first, at) => (first === null ? at : DateTime.min(first, at)),
      null,
    );
  const latestCompletedRunAt =
    firstLinkAskedAt === null
      ? null
      : yield* latestCompletedRunSince(threads, threadId, firstLinkAskedAt);
  const cardIds = cards.flatMap((card) =>
    cardWaits(card, shell, latestCompletedRunAt) ? [RuntimeRequestId.make(card.id)] : [],
  );
  const shown = shell.pendingRuntimeRequest;
  if (shown?.userOnly === true && !cardIds.includes(shown.id)) cardIds.push(shown.id);
  return [...requests, ...cardIds.map((requestId): PendingAsk => ({ requestId, kind: "card" }))];
});

/** One line of at most 300 characters, or with `full` the reply as written. */
export function replyPreview(text: string, full = false): string {
  const line = full ? text.trim() : text.replace(/\s+/g, " ").trim();
  const max = full ? FULL_REPLY_LENGTH : REPLY_PREVIEW_LENGTH;
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

/** One line: the whole reply when short, else its start and its end. */
export function reportPreview(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= REPORT_REPLY_LENGTH) return line;
  return `${line.slice(0, REPORT_REPLY_HEAD).trimEnd()} … ${line.slice(-REPORT_REPLY_TAIL).trimStart()}`;
}

const clipAsk = (lines: ReadonlyArray<string>) => {
  const text = lines.join("\n").trim();
  return text.length <= ASK_LENGTH ? text : `${text.slice(0, ASK_LENGTH - 1).trimEnd()}…`;
};

function askLines(request: Pick<FleetRequestReadResult, "questions" | "approval">) {
  return request.approval === undefined
    ? request.questions.flatMap((question) => [
        question.question,
        ...question.options.map((option) =>
          option.description.trim() === ""
            ? `- ${option.label}`
            : `- ${option.label}: ${option.description}`,
        ),
      ])
    : [
        request.approval.prompt ?? `Approve ${request.approval.requestKind}`,
        ...(request.approval.appName === null ? [] : [`App: ${request.approval.appName}`]),
      ];
}

/** A pending request as the thread put it: its questions and their options, or what an approval asks to do. */
export function askText(request: Pick<FleetRequestReadResult, "questions" | "approval">): string {
  return clipAsk(askLines(request));
}

const readRequestItem = Effect.fn("agentStatus.readRequestItem")(function* (
  threads: Pick<ThreadManagementService.ThreadManagementService["Service"], "getThreadRecords">,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
) {
  const { turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
    turnItemTypes: ["user_input_request", "approval_request", "secret_request", "link_request"],
  });
  return turnItems.find((candidate) =>
    candidate.type === "user_input_request" || candidate.type === "approval_request"
      ? candidate.requestId === requestId
      : (candidate.type === "secret_request" || candidate.type === "link_request") &&
        RuntimeRequestId.make(candidate.id) === requestId,
  );
});

function itemAskLines(item: OrchestrationV2TurnItem | undefined) {
  switch (item?.type) {
    case "user_input_request":
      return askLines({ questions: item.questions });
    case "approval_request":
      return askLines({
        questions: [],
        approval: {
          requestKind: item.requestKind,
          prompt: item.prompt ?? null,
          appName: item.appName ?? null,
          options: item.options ?? [],
        },
      });
    case "secret_request":
      return [`Asks for ${item.label}.`, item.reason];
    case "link_request":
      return [`Asks to link ${item.url ?? item.label ?? "another machine"}.`, item.reason];
    default:
      return null;
  }
}

/**
 * A request in a thread here, as Main's card shows it. A tap answers the whole request, so tap
 * choices come only with the request's own words, read at once and shown uncut.
 */
export const readAskChoices = Effect.fn("agentStatus.readAskChoices")(function* (
  threads: Pick<ThreadManagementService.ThreadManagementService["Service"], "getThreadRecords">,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
) {
  const item = yield* readRequestItem(threads, threadId, requestId);
  if (item === undefined) return {};
  const text = (itemAskLines(item) ?? []).join("\n").trim();
  if (text === "" || text.length > ASK_LENGTH) return { requestItemId: item.id };
  if (item.type === "approval_request") {
    // Without the provider's own prompt the card can't show what Approve allows.
    if ((item.prompt ?? "").trim() === "") return { requestItemId: item.id };
    // Approve and Decline send these two; a provider's own choices may take neither.
    const takes = (decision: ProviderApprovalDecision) =>
      item.options === undefined || item.options.some((option) => option.decision === decision);
    return takes("accept") && takes("decline")
      ? { requestItemId: item.id, approval: true, text }
      : { requestItemId: item.id };
  }
  if (item.type !== "user_input_request" || item.questions.some((q) => q.multiSelect)) {
    return { requestItemId: item.id };
  }
  return {
    requestItemId: item.id,
    questions: item.questions.map((question) => ({
      id: question.id,
      options: question.options.map((option) => ({
        label: option.label,
        ...(option.value === undefined ? {} : { value: option.value }),
      })),
    })),
    text,
  };
});

/** The text of a request or card in a thread here, or null when it has none by that id. */
export const readAsk = Effect.fn("agentStatus.readAsk")(function* (
  threads: Pick<ThreadManagementService.ThreadManagementService["Service"], "getThreadRecords">,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
) {
  const lines = itemAskLines(yield* readRequestItem(threads, threadId, requestId));
  return lines === null ? null : clipAsk(lines);
});

/** The last assistant reply of the thread's latest run, previewed unless `full`. Reads that run's messages only. */
export const readLatestReply = Effect.fn("agentStatus.readLatestReply")(function* (
  threads: Pick<ThreadManagementService.ThreadManagementService["Service"], "getThreadRecords">,
  shell: Pick<OrchestrationV2ThreadShell, "id" | "latestRunId">,
  full = false,
) {
  if (shell.latestRunId === null) return null;
  const { messages } = yield* threads.getThreadRecords(shell.id, ["messages"], {
    messageRunIds: [shell.latestRunId],
    messageRoles: ["assistant"],
  });
  const reply = messages.findLast((message) => message.text.trim() !== "");
  return reply === undefined ? null : replyPreview(reply.text, full);
});

export type ThreadLinker = (
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  title: string,
) => string;

function shellStatus(
  shell: OrchestrationV2ThreadShell,
  attention: ReturnType<typeof attentionOf>,
): AgentStatusKind {
  if (attention?.kind === "question" || attention?.kind === "approval") return "waiting";
  if (attention?.kind === "failed") return "failed";
  if (shell.activeRunId !== null || isLiveSubagentShell(shell)) return "running";
  if (shell.status === "completed") return "finished";
  // A thread that never ran waits for its first message.
  if (shell.status === "idle") return "waiting";
  return "failed";
}

function shellChild(
  environmentId: EnvironmentId,
  shell: OrchestrationV2ThreadShell,
  latestReply: string | null,
  link: ThreadLinker,
): AgentStatusChild {
  const attention = attentionOf(shell);
  const status = shellStatus(shell, attention);
  const ended = status === "finished" || status === "failed";
  return {
    environmentId,
    threadId: shell.id,
    title: shell.title,
    link: link({ environmentId, threadId: shell.id }, shell.title),
    status,
    attention:
      attention?.kind === "question" || attention?.kind === "approval" ? attention.kind : null,
    completedAt:
      ended && shell.latestRunCompletedAt != null
        ? DateTime.formatIso(shell.latestRunCompletedAt)
        : null,
    latestReply,
  };
}

const TASK_STATUS: Record<OrchestrationV2Subagent["status"], AgentStatusKind> = {
  pending: "running",
  idle: "running",
  running: "running",
  waiting: "waiting",
  completed: "finished",
  failed: "failed",
  cancelled: "failed",
  interrupted: "failed",
};

function remoteTaskChild(
  task: OrchestrationV2Subagent,
  link: ThreadLinker,
  full: boolean,
): ReadonlyArray<AgentStatusChild> {
  const remote = task.remoteChild;
  if (task.origin !== "app_owned" || remote === undefined) return [];
  const title = remote.title ?? task.title ?? remote.label;
  return [
    {
      environmentId: remote.environmentId,
      threadId: remote.threadId,
      title,
      link: link(remote, title),
      status: TASK_STATUS[task.status],
      // Its questions and approvals are answered where it runs; which one is not known here.
      attention: null,
      completedAt: task.completedAt === null ? null : DateTime.formatIso(task.completedAt),
      latestReply: task.result === null ? null : replyPreview(task.result, full),
    },
  ];
}

const newestFirst = (left: AgentStatusChild, right: AgentStatusChild) =>
  (right.completedAt ?? "").localeCompare(left.completedAt ?? "");

/**
 * Groups an agent's threads: those on its own environment, and the tasks it
 * handed to linked environments. Several tasks can follow up one thread
 * there; the newest one speaks for it.
 */
export function groupAgentChildren(input: {
  readonly environmentId: EnvironmentId;
  readonly shells: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly replies: ReadonlyMap<ThreadId, string | null>;
  readonly subagents: ReadonlyArray<OrchestrationV2Subagent>;
  readonly link: ThreadLinker;
  readonly full: boolean;
}): AgentStatusChildren {
  const byThread = new Map<string, AgentStatusChild>();
  const add = (child: AgentStatusChild) => {
    const key = `${child.environmentId}\u0000${child.threadId}`;
    if (!byThread.has(key)) byThread.set(key, child);
  };
  for (const shell of input.shells) {
    add(shellChild(input.environmentId, shell, input.replies.get(shell.id) ?? null, input.link));
  }
  const newestTasks = input.subagents.toSorted(
    (left, right) =>
      DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
  );
  const tasks = newestTasks.flatMap((task) => remoteTaskChild(task, input.link, input.full));
  for (const child of tasks) add(child);
  const children = [...byThread.values()];
  const having = (status: AgentStatusKind) => children.filter((child) => child.status === status);
  return {
    running: having("running"),
    waiting: having("waiting"),
    failed: having("failed").toSorted(newestFirst).slice(0, RECENT_LIMIT),
    recentlyFinished: having("finished").toSorted(newestFirst).slice(0, RECENT_LIMIT),
  };
}
