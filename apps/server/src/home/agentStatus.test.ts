import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { groupAgentChildren, readAskChoices, readPendingAsks } from "./agentStatus.ts";

const hub = EnvironmentId.make("hub");
const box = EnvironmentId.make("box");
const at = (ms: number) => DateTime.makeUnsafe(ms);

const shell = (
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(ThreadId.make(id), { activeRunId: null }),
  status: "completed",
  ...overrides,
});

const asking = (id: string, kind: "user_input" | "command" | "auth_refresh") =>
  shell(id, {
    status: "waiting",
    pendingRuntimeRequest: { id: `request-${id}`, kind, createdAt: at(0) },
  } as Partial<OrchestrationV2ThreadShell>);

const remoteTask = (
  threadId: string,
  status: OrchestrationV2Subagent["status"],
  updatedMs: number,
  result: string | null = null,
): OrchestrationV2Subagent =>
  ({
    origin: "app_owned",
    childThreadId: null,
    remoteChild: { environmentId: box, threadId: ThreadId.make(threadId), label: "box" },
    title: `Task ${threadId}`,
    status,
    result,
    completedAt: status === "completed" ? at(updatedMs) : null,
    updatedAt: at(updatedMs),
  }) as unknown as OrchestrationV2Subagent;

const group = (
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  subagents: ReadonlyArray<OrchestrationV2Subagent> = [],
  full = false,
) =>
  groupAgentChildren({
    environmentId: hub,
    shells,
    replies: new Map([[ThreadId.make("done"), "Fixed the build."]]),
    subagents,
    link: (ref, title) => `[${title}](${ref.environmentId}/${ref.threadId})`,
    full,
  });

const summary = (children: ReturnType<typeof group>) =>
  Object.fromEntries(
    Object.entries(children).map(([status, list]) => [
      status,
      list.map((child) => [child.threadId, child.attention]),
    ]),
  );

describe("groupAgentChildren", () => {
  it("groups threads here by what they need", () => {
    const children = group([
      shell("running", {
        status: "running",
        activeRunId: liveThreadShell(ThreadId.make("r")).activeRunId,
      }),
      asking("question", "user_input"),
      asking("approval", "command"),
      // A sign-in refresh is the user's alone, not something to raise.
      {
        ...asking("refreshing", "auth_refresh"),
        activeRunId: liveThreadShell(ThreadId.make("r")).activeRunId,
      },
      // Its own run ended, but the sub-agents it started are still working.
      shell("activity", { activityRunStatus: "running", latestRunCompletedAt: at(3_000) }),
      shell("background", {
        pendingBackgroundTasks: [{ kind: "subagent", taskId: "task-1" }],
        latestRunCompletedAt: at(3_000),
      } as Partial<OrchestrationV2ThreadShell>),
      shell("failed", { status: "failed", latestRunCompletedAt: at(2_000) }),
      shell("idle", { status: "idle" }),
      shell("done", { latestRunCompletedAt: at(1_000) }),
      shell("quiet", { latestRunCompletedAt: at(500) }),
    ]);
    expect(summary(children)).toEqual({
      running: [
        ["running", null],
        ["refreshing", null],
        ["activity", null],
        ["background", null],
      ],
      waiting: [
        ["question", "question"],
        ["approval", "approval"],
        ["idle", null],
      ],
      failed: [["failed", null]],
      recentlyFinished: [
        ["done", null],
        ["quiet", null],
      ],
    });
    expect(children.recentlyFinished[0]).toMatchObject({
      link: "[done](hub/done)",
      completedAt: "1970-01-01T00:00:01.000Z",
      latestReply: "Fixed the build.",
    });
    expect(children.recentlyFinished[1]?.latestReply).toBeNull();
  });

  it("lets the newest task speak for a linked thread and keeps a few finished, newest first", () => {
    const children = group(
      Array.from({ length: 6 }, (_, index) =>
        shell(`done-${index}`, { latestRunCompletedAt: at(index * 1_000) }),
      ),
      [
        remoteTask("followed-up", "completed", 1_000, "First answer."),
        remoteTask("followed-up", "running", 9_000),
        remoteTask("asked", "waiting", 3_000),
        remoteTask("stopped", "interrupted", 4_000),
        remoteTask("answered", "completed", 8_000, `Done. ${"x".repeat(400)}`),
      ],
    );
    expect(summary(children)).toEqual({
      running: [["followed-up", null]],
      waiting: [["asked", null]],
      failed: [["stopped", null]],
      recentlyFinished: [
        ["answered", null],
        ["done-5", null],
        ["done-4", null],
        ["done-3", null],
        ["done-2", null],
      ],
    });
    expect(children.running[0]).toMatchObject({
      environmentId: "box",
      link: "[Task followed-up](box/followed-up)",
    });
    expect(children.recentlyFinished[0]?.latestReply).toHaveLength(300);
  });

  it("returns a linked task's whole result with full, up to the cap", () => {
    const whole = `Done.\n\n${"x".repeat(400)}`;
    const reply = (result: string) =>
      group([], [remoteTask("answered", "completed", 1_000, result)], true).recentlyFinished[0]
        ?.latestReply;
    expect(reply(whole)).toBe(whole);
    expect(reply("x".repeat(30_000))).toHaveLength(20_000);
  });
});

describe("readPendingAsks", () => {
  it.effect(
    "lists every question, approval and card still waiting, whichever the shell shows",
    () =>
      Effect.gen(function* () {
        const request = (id: string, kind: string, status: string) => ({
          id: RuntimeRequestId.make(id),
          kind,
          status,
        });
        const card = (id: string, type: string, overrides: object = {}) => ({
          id,
          type,
          status: "waiting",
          nodeId: "node-1",
          runId: "run-live",
          startedAt: at(10),
          updatedAt: at(10),
          ...overrides,
        });
        const shown = {
          value: {
            status: "waiting",
            activeRunId: "run-live",
            latestRunRequestedAt: at(30),
            latestUserAuthoredMessageAt: at(5),
            pendingRuntimeRequest: { id: RuntimeRequestId.make("first"), kind: "command" },
          } as object,
        };
        const threads = {
          getThreadRecords: () =>
            Effect.succeed({
              runtimeRequests: [
                request("first", "command", "pending"),
                request("answered", "user_input", "resolved"),
                request("sign-in", "auth_refresh", "pending"),
                request("tool", "dynamic_tool_call", "pending"),
                request("second", "user_input", "pending"),
              ],
              turnItems: [
                card("secret-card", "secret_request"),
                card("link-card", "link_request", {
                  runId: "run-old",
                  startedAt: at(25),
                  updatedAt: at(25),
                }),
                card("ended-run-secret", "secret_request", { runId: "run-old" }),
                card("given-secret", "secret_request", { status: "completed" }),
                card("written-past-link", "link_request", { startedAt: at(1), updatedAt: at(1) }),
                card("run-past-link", "link_request", { startedAt: at(15), updatedAt: at(15) }),
              ],
              // A later run completed after one link card; only T3's own compaction after the other.
              runs: [
                { id: "run-2", status: "completed", requestedAt: at(20), userMessageId: "m-2" },
                { id: "run-c", status: "completed", requestedAt: at(40), userMessageId: "m-c" },
              ],
              messages: [
                { id: "m-c", role: "user", text: "/compact", idleCompaction: "beforeCacheExpires" },
              ],
            }),
          getThreadShell: () => Effect.sync(() => shown.value),
        } as unknown as Parameters<typeof readPendingAsks>[0];
        const waiting = [
          { requestId: "first", kind: "approval" },
          { requestId: "second", kind: "question" },
          { requestId: "secret-card", kind: "card" },
          { requestId: "link-card", kind: "card" },
        ];
        expect(yield* readPendingAsks(threads, ThreadId.make("a"))).toEqual(waiting);

        shown.value = {
          ...shown.value,
          pendingRuntimeRequest: { id: "secret-card", kind: "user_input", userOnly: true },
        };
        expect(yield* readPendingAsks(threads, ThreadId.make("a"))).toEqual(waiting);
      }),
  );
});

describe("readAskChoices", () => {
  it.effect(
    "offers taps with the request's own words, Approve only when the provider takes accept and decline, and none when the words do not fit",
    () =>
      Effect.gen(function* () {
        const approval = (id: string, options?: ReadonlyArray<object>) => ({
          type: "approval_request",
          id,
          requestId: id,
          requestKind: "command",
          prompt: "Run git status?",
          ...(options === undefined ? {} : { options }),
        });
        // Main's card holds 4,000 characters, so a tap would answer for a tail it cannot show.
        const long = `${"x".repeat(4_000)} && echo SECOND_STEP`;
        const question = (id: string, text: string) => ({
          type: "user_input_request",
          id,
          requestId: id,
          questions: [
            {
              id: "q",
              question: text,
              multiSelect: false,
              options: [{ label: "Yes", description: "" }],
            },
          ],
        });
        const threads = {
          getThreadRecords: () =>
            Effect.succeed({
              turnItems: [
                { type: "secret_request", id: "card-1", label: "GitHub token", reason: null },
                { type: "link_request", id: "card-2", label: "Laptop", url: null, reason: null },
                approval("plain"),
                approval("both", [
                  { decision: "accept", label: "Yes" },
                  { decision: "decline", label: "No" },
                ]),
                approval("always-only", [
                  { decision: "acceptForSession", label: "Always allow" },
                  { decision: "decline", label: "Deny" },
                  { decision: "cancel", label: "Cancel" },
                ]),
                { ...approval("long"), prompt: long },
                { ...approval("no-prompt"), prompt: undefined },
                { ...approval("blank-prompt"), prompt: "  " },
                question("pick", "Ship it?"),
                question("long-question", long),
              ],
            }),
        } as unknown as Parameters<typeof readAskChoices>[0];
        const threadId = ThreadId.make("thread-a");
        const choices = (id: string) =>
          readAskChoices(threads, threadId, RuntimeRequestId.make(id));
        for (const card of [
          "card-1",
          "card-2",
          "always-only",
          "long",
          "no-prompt",
          "blank-prompt",
          "long-question",
        ]) {
          expect(yield* choices(card)).toEqual({ requestItemId: card });
        }
        for (const id of ["plain", "both"]) {
          expect(yield* choices(id)).toEqual({
            requestItemId: id,
            approval: true,
            text: "Run git status?",
          });
        }
        expect(yield* choices("pick")).toEqual({
          requestItemId: "pick",
          questions: [{ id: "q", options: [{ label: "Yes" }] }],
          text: "Ship it?\n- Yes",
        });
      }),
  );
});
