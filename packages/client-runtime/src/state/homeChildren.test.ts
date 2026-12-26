import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  homeChildAttention,
  rollUpHomeAttention,
  sameHomeChildren,
  selectHomeChildren,
  type HomeChildAttention,
  type HomeChildShell,
} from "./homeChildren.ts";
import type { ThreadRunSummary, ThreadRuntimeSummary } from "./models.ts";

const here = EnvironmentId.make("environment-home");
const elsewhere = EnvironmentId.make("environment-linked");
const homeRef = { environmentId: here, threadId: ThreadId.make("home:1") };

function runtime(status: ThreadRuntimeSummary["status"]): ThreadRuntimeSummary {
  return {
    status,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: null,
    lastError: null,
    updatedAt: "2026-06-01T00:00:00.000Z",
  };
}

function run(status: ThreadRunSummary["status"]): ThreadRunSummary {
  return {
    runId: RunId.make("run-1"),
    status,
    requestedAt: "2026-06-01T00:00:00.000Z",
    startedAt: "2026-06-01T00:01:00.000Z",
    completedAt: status === "running" ? null : "2026-06-01T00:09:00.000Z",
    assistantMessageId: null,
  };
}

function pullRequest(
  number: number,
  state: "open" | "merged",
  times: { readonly linkedAt?: string; readonly updatedAt?: string } = {},
): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "acme/app",
    number,
    url: `https://github.com/acme/app/pull/${number}`,
    source: "agent",
    linkedAt: times.linkedAt ?? "2026-06-01T00:00:00.000Z",
    snapshot: {
      state,
      title: `PR ${number}`,
      headBranch: "feature",
      baseBranch: "main",
      isDraft: false,
      updatedAt: times.updatedAt ?? null,
      syncedAt: "2026-06-01T00:00:00.000Z",
    },
    stack: null,
  };
}

function shell(id: string, overrides: Partial<HomeChildShell> = {}): HomeChildShell {
  return {
    environmentId: here,
    id: ThreadId.make(id),
    title: id,
    archivedAt: null,
    settledOverride: null,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default",
    pendingSubagentRequest: null,
    pendingUserInputAt: null,
    source: { pendingRuntimeRequest: null },
    latestUserMessageAt: null,
    runtime: null,
    latestRun: run("completed"),
    updatedAt: "2026-06-01T00:10:00.000Z",
    pullRequests: [],
    ...overrides,
  };
}

describe("selectHomeChildren", () => {
  it.each([
    ["a thread Home launched", shell("home-launched:a"), 1],
    ["an archived launched thread", shell("home-launched:a", { archivedAt: "2026-06-02" }), 0],
    ["an ordinary thread", shell("thread-a"), 0],
    ["Home itself", shell("home:1"), 0],
  ])("counts %s", (_case, input, total) => {
    expect(selectHomeChildren([input], homeRef).total).toBe(total);
  });

  it.each([
    ["asking a question", { hasPendingUserInput: true }, 1],
    ["waiting on an approval", { hasPendingApprovals: true }, 1],
    ["working", { runtime: runtime("running"), latestRun: run("running") }, 0],
  ])("lists the Orchestrator %s as needing you", (_case, overrides, needsYou) => {
    const orchestrator = shell("home-orchestrator:1", overrides);
    expect(selectHomeChildren([], homeRef, orchestrator).needsYou).toHaveLength(needsYou);
  });

  it("lists each thread with an open ask in Main as needing you, once", () => {
    const ask = (threadId: string, since: string, environmentId = here) => ({
      ref: { environmentId, threadId: ThreadId.make(threadId) },
      title: threadId,
      since,
    });
    const children = selectHomeChildren(
      [
        shell("home-launched:done"),
        shell("home-launched:pending", {
          hasPendingUserInput: true,
          pendingUserInputAt: "2026-06-01T00:07:00.000Z",
        }),
      ],
      homeRef,
      undefined,
      [
        ask("home-launched:done", "2026-06-01T00:12:00.000Z"),
        ask("home-launched:done", "2026-06-01T00:11:00.000Z"),
        ask("home-launched:pending", "2026-06-01T00:08:00.000Z"),
        ask("home-launched:archived", "2026-06-01T00:13:00.000Z", elsewhere),
      ],
    );
    expect(
      children.needsYou.map((child) => [child.title, child.need, child.since, child.remote]),
    ).toEqual([
      ["home-launched:pending", "question", "2026-06-01T00:07:00.000Z", false],
      ["home-launched:done", "question", "2026-06-01T00:11:00.000Z", false],
      ["home-launched:archived", "question", "2026-06-01T00:13:00.000Z", true],
    ]);
    expect(children.recent).toEqual([]);
    expect(children.total).toBe(3);
  });

  it.each([
    ["a pending approval", { hasPendingApprovals: true }, "needs-you", "approval"],
    [
      "a subagent approval",
      { pendingSubagentRequest: "approval" as const },
      "needs-you",
      "approval",
    ],
    ["a pending question", { hasPendingUserInput: true }, "needs-you", "question"],
    [
      "a subagent question",
      { pendingSubagentRequest: "user_input" as const },
      "needs-you",
      "question",
    ],
    ["an active run", { runtime: runtime("running"), latestRun: run("running") }, "running", null],
    ["a waiting run", { runtime: runtime("waiting"), latestRun: run("waiting") }, "running", null],
    ["an idle launch that never ran", { runtime: null, latestRun: null }, "done", null],
    ["a thread parked on background work", { runtime: runtime("idle") }, "running", null],
    [
      "a settled plan waiting for review",
      {
        interactionMode: "plan" as const,
        hasActionableProposedPlan: true,
        runtime: runtime("idle"),
      },
      "done",
      null,
    ],
    ["a failed runtime", { runtime: runtime("failed") }, "failed", null],
    ["a failed run", { runtime: null, latestRun: run("failed") }, "failed", null],
    ["a finished run", { runtime: null }, "done", null],
  ] as const)("shows %s as %s", (_case, overrides, state, need) => {
    const children = selectHomeChildren([shell("home-launched:a", overrides)], homeRef);
    const [child] = [...children.needsYou, ...children.running, ...children.recent];
    expect(child).toMatchObject({ state, need });
  });

  it("dates each child by what it is doing and orders each group", () => {
    const approval = {
      hasPendingApprovals: true,
      source: {
        pendingRuntimeRequest: {
          kind: "command" as const,
          id: RuntimeRequestId.make("approval"),
          createdAt: DateTime.makeUnsafe("2026-06-01T00:06:00.000Z"),
        },
      },
    };
    const children = selectHomeChildren(
      [
        shell("home-launched:approval", approval),
        shell("home-launched:late", {
          runtime: runtime("running"),
          latestRun: { ...run("running"), startedAt: "2026-06-01T00:05:00.000Z" },
        }),
        shell("home-launched:early", { runtime: runtime("running"), latestRun: run("running") }),
        shell("home-launched:queued-follow-up", {
          runtime: {
            ...runtime("running"),
            activeRunId: RunId.make("active"),
            activityStartedAt: "2026-06-01T00:03:00.000Z",
          },
          latestRun: {
            ...run("queued"),
            requestedAt: "2026-06-01T00:08:00.000Z",
            startedAt: null,
            completedAt: null,
          },
        }),
        shell("home-launched:asks", {
          hasPendingUserInput: true,
          pendingUserInputAt: "2026-06-01T00:07:00.000Z",
          environmentId: elsewhere,
        }),
        shell("home-launched:old", {
          latestRun: { ...run("completed"), completedAt: "2026-06-01T00:02:00.000Z" },
        }),
        shell("home-launched:new", { latestRun: run("failed") }),
      ],
      homeRef,
      shell("home-orchestrator:1", approval),
    );
    expect(children.needsYou).toMatchObject([
      { title: "home-orchestrator:1", since: "2026-06-01T00:06:00.000Z" },
      { title: "home-launched:approval", since: "2026-06-01T00:06:00.000Z" },
      { title: "home-launched:asks", since: "2026-06-01T00:07:00.000Z", remote: true },
    ]);
    expect(children.running.map((child) => [child.title, child.since])).toEqual([
      ["home-launched:early", "2026-06-01T00:01:00.000Z"],
      ["home-launched:queued-follow-up", "2026-06-01T00:03:00.000Z"],
      ["home-launched:late", "2026-06-01T00:05:00.000Z"],
    ]);
    expect(children.recent.map((child) => [child.title, child.since, child.remote])).toEqual([
      ["home-launched:new", "2026-06-01T00:09:00.000Z", false],
      ["home-launched:old", "2026-06-01T00:02:00.000Z", false],
    ]);
  });

  it("lists each open pull request once", () => {
    const children = selectHomeChildren(
      [
        shell("home-launched:a", {
          pullRequests: [pullRequest(7, "open"), pullRequest(8, "merged")],
        }),
        shell("home-launched:b", { pullRequests: [pullRequest(7, "open")] }),
        shell("thread-c", { pullRequests: [pullRequest(9, "open")] }),
      ],
      homeRef,
    );
    expect(children.openPullRequests).toEqual([
      { number: 7, title: "PR 7", url: "https://github.com/acme/app/pull/7" },
    ]);
  });

  it("lists open pull requests newest first, by update time or else link time", () => {
    const children = selectHomeChildren(
      [
        shell("home-launched:a", {
          pullRequests: [
            pullRequest(1, "open", { linkedAt: "2026-06-02T00:00:00.000Z" }),
            pullRequest(3, "open", {
              linkedAt: "2026-06-04T00:00:00.000Z",
              updatedAt: "2026-06-01T00:00:00Z",
            }),
          ],
        }),
        shell("home-launched:b", {
          pullRequests: [pullRequest(2, "open", { updatedAt: "2026-06-03T00:00:00Z" })],
        }),
      ],
      homeRef,
    );
    expect(children.openPullRequests.map((pullRequest) => pullRequest.number)).toEqual([2, 1, 3]);
  });
});

describe("sameHomeChildren", () => {
  it("ignores a working child's streaming ticks but not a change of state", () => {
    const working = shell("home-launched:a", {
      runtime: runtime("running"),
      latestRun: run("running"),
    });
    const selected = selectHomeChildren([working], homeRef);
    const ticked = selectHomeChildren(
      [{ ...working, updatedAt: "2026-06-01T00:11:00.000Z" }],
      homeRef,
    );
    const finished = selectHomeChildren(
      [{ ...working, runtime: null, latestRun: run("completed") }],
      homeRef,
    );
    expect(sameHomeChildren(selected, ticked)).toBe(true);
    expect(sameHomeChildren(selected, finished)).toBe(false);
  });
});

describe("rollUpHomeAttention", () => {
  it.each<[string, ReadonlyArray<HomeChildAttention | null>, HomeChildAttention | null]>([
    ["no children", [], null],
    ["only finished children", [null, null], null],
    ["a running child", [null, "working"], "working"],
    ["a question over running work", ["working", "question"], "question"],
    ["an approval over a question", ["question", "approval", "working"], "approval"],
  ])("%s", (_case, attentions, expected) => {
    expect(rollUpHomeAttention(attentions)).toBe(expected);
  });

  it("prefers a child's approval over its question", () => {
    expect(
      homeChildAttention(
        shell("home-launched:a", { hasPendingApprovals: true, hasPendingUserInput: true }),
      ),
    ).toBe("approval");
  });
});
