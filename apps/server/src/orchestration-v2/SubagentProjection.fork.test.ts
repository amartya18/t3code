import { assert, it } from "@effect/vitest";
import { NodeId, ProjectId, ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";

import { makeSubagentChildThread } from "@t3tools/provider-core/server/subagentProjection";

const parentThreadId = ThreadId.make("thread:custom-mode-parent");
const childProviderInstanceId = ProviderInstanceId.make("claude");
const createdAt = DateTime.makeUnsafe("2026-07-24T09:00:00.000Z");

it("resets a subagent child's custom mode", () => {
  const parentThread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: parentThreadId,
    projectId: ProjectId.make("project:custom-mode"),
    title: "Parent in a custom mode",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "plan",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: parentThreadId },
    forkedFrom: null,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    deletedAt: null,
    customMode: { status: "on", skill: "review", updatedAt: "2026-07-24T09:06:00.000Z" },
  };
  const childThread = makeSubagentChildThread({
    parentThread,
    childThreadId: ThreadId.make("thread:custom-mode-child"),
    parentNodeId: NodeId.make("node:custom-mode-parent"),
    activeProviderThreadId: ProviderThreadId.make("provider-thread:custom-mode-child"),
    providerInstanceId: childProviderInstanceId,
    modelSelection: { instanceId: childProviderInstanceId, model: "claude-opus-4-1" },
    title: "Child",
    now: createdAt,
    createdBy: "agent",
    creationSource: "provider",
  });

  assert.isNull(childThread.customMode);
});
