import {
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as GitManager from "../git/GitManager.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadPullRequestService from "./ThreadPullRequestService.ts";

const NOW = DateTime.makeUnsafe("2026-09-20T00:00:00.000Z");

it.effect("links the open pull request of another project's repository in a worktree thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const threadId = ThreadId.make("other-project-thread");
      const checkouts = "/worktrees/devroot/task";
      const thread: OrchestrationV2ThreadShell = {
        id: threadId,
        projectId: ProjectId.make("project-1"),
        title: "Other project",
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "feature/vault",
        worktreePath: `${checkouts}/t3code`,
        activeProviderThreadId: null,
        lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
        forkedFrom: null,
        createdBy: "user",
        creationSource: "web",
        activeRunId: null,
        latestRunId: null,
        status: "idle",
        pendingRuntimeRequest: null,
        latestVisibleMessage: null,
        latestUserMessageAt: null,
        hasActionableProposedPlan: false,
        itemCount: 0,
        visibleItemCount: 0,
        createdAt: NOW,
        updatedAt: NOW,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      const project: OrchestrationProjectShell = {
        id: thread.projectId,
        title: "t3code",
        workspaceRoot: "/devroot/t3code",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-08-01T00:00:00.000Z",
        updatedAt: "2026-08-01T00:00:00.000Z",
      };
      const activation = yield* Deferred.make<void>();
      const domainEvents = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const lookedUp = yield* Queue.unbounded<void>();
      const lookups: Array<{ readonly cwd: string; readonly branch: string }> = [];
      const dispatched: Array<OrchestrationV2ServerCommand> = [];
      const dependencies = Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.fromQueue(domainEvents),
          getPullRequestSnapshot: () =>
            Effect.succeed({
              schemaVersion: 2,
              snapshotSequence: 1,
              threads: [thread],
              archivedThreads: [],
            }),
          getThreadRecords: () =>
            Effect.succeed({
              checkpointScopes: ["vault", "docs"].map((name) => ({
                id: `scope-${name}`,
                runId: null,
                kind: "manual",
                cwd: `${checkouts}/${name}`,
                repositoryPath: `/devroot/${name}`,
              })),
            } as never),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command as OrchestrationV2ServerCommand);
              return {} as never;
            }),
        }),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          listShells: () => Effect.succeed([project]),
          getShell: () => Effect.succeedSome(project),
        }),
        Layer.mock(GitManager.GitManager)({
          localStatus: ({ cwd }) =>
            Effect.succeed({
              isRepo: true,
              refName: cwd.endsWith("/vault") ? "feature/vault" : "other",
              isDefaultRef: false,
            } as never),
          branchPullRequest: (input) =>
            Queue.offer(lookedUp, undefined).pipe(
              Effect.map(() => {
                lookups.push(input);
                return {
                  number: 3,
                  title: "Vault change",
                  url: "https://github.com/Acme/Vault/pull/3",
                  baseRef: "main",
                  headRef: input.branch,
                  state: "open" as const,
                  repositoryKey: "github.com/acme/vault",
                  updatedAt: null,
                };
              }),
            ),
        }),
        Layer.mock(PullRequestService.PullRequestService)({}),
        Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
        Layer.mock(BackgroundPolicy.BackgroundPolicy)({
          shouldRunScopeWork: () => Effect.succeed(false),
          shouldRunOpportunisticWork: Effect.succeed(false),
        }),
        Layer.succeed(ServerActivation.ServerActivation, Deferred.await(activation)),
        Layer.succeed(
          SecureRandom.SecureRandom,
          SecureRandom.make((size) => new Uint8Array(size).fill(1)),
        ),
        FileSystem.layerNoop({}),
        Path.layer,
      );
      yield* Effect.gen(function* () {
        const service = yield* ThreadPullRequestService.make;
        yield* service.start();
        yield* Deferred.succeed(activation, undefined);
        yield* service.drain;
        yield* Queue.offer(domainEvents, {
          type: "checkpoint.captured",
          threadId: thread.id,
        } as OrchestrationV2DomainEvent);
        yield* Queue.take(lookedUp);
        yield* service.drain;

        expect(lookups).toEqual([{ cwd: `${checkouts}/vault`, branch: "feature/vault" }]);
        expect(dispatched).toMatchObject([
          {
            type: "thread.pull-request.link",
            threadId: thread.id,
            host: "github.com",
            repository: "acme/vault",
            number: 3,
            source: "created",
          },
        ]);
      }).pipe(Effect.provide(dependencies));
    }),
  ),
);
