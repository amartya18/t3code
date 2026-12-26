import { assert, type Vitest } from "@effect/vitest";
import {
  AgentCallId,
  CommandId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Effect from "effect/Effect";

import * as Orchestrator from "./Orchestrator.ts";

export const voiceRelayTests = (
  it: Vitest.MethodsNonLive<Orchestrator.OrchestratorV2>,
  modelSelection: ModelSelection,
) => {
  it.effect("keeps a voice relay's stamp on started and queued messages", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-layer-voice-relay-thread");
      const voiceRelay = { callId: AgentCallId.make("1d6f0c1e-4b7a-4c39-9a51-0e8b9f6d2a10") };
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-voice-relay-create"),
        threadId,
        projectId: ProjectId.make("runtime-layer-voice-relay-project"),
        title: "Voice relay",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/tmp/runtime-layer-voice-relay",
      });
      for (const [suffix, type] of [
        ["started", "start_immediately"],
        ["queued", "queue_after_active"],
      ] as const) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: ThreadId.make("voice-thread"),
          voiceRelay,
          commandId: CommandId.make(`runtime-layer-voice-relay-${suffix}`),
          threadId,
          messageId: MessageId.make(`runtime-layer-voice-relay-${suffix}`),
          text: `Amar (voice): ${suffix}`,
          attachments: [],
          modelSelection,
          dispatchMode: { type },
        });
      }

      const projection = yield* orchestrator.getThreadProjection(threadId);
      for (const suffix of ["started", "queued"]) {
        const message = projection.messages.find(
          (candidate) => candidate.id === `runtime-layer-voice-relay-${suffix}`,
        );
        assert.deepStrictEqual(message?.voiceRelay, voiceRelay);
      }
      const startedItem = projection.turnItems.find(
        (item) =>
          item.type === "user_message" && item.messageId === "runtime-layer-voice-relay-started",
      );
      assert.deepStrictEqual(
        startedItem?.type === "user_message" ? startedItem.voiceRelay : undefined,
        voiceRelay,
      );
    }),
  );

  it.effect("refuses to edit a queued voice relay, which must stay the user's words", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-layer-voice-relay-edit-thread");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-voice-relay-edit-create"),
        threadId,
        projectId: ProjectId.make("runtime-layer-voice-relay-edit-project"),
        title: "Voice relay edit",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/tmp/runtime-layer-voice-relay-edit",
      });
      for (const [suffix, type] of [
        ["started", "start_immediately"],
        ["queued", "queue_after_active"],
      ] as const) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: ThreadId.make("voice-thread"),
          voiceRelay: {},
          commandId: CommandId.make(`runtime-layer-voice-relay-edit-${suffix}`),
          threadId,
          messageId: MessageId.make(`runtime-layer-voice-relay-edit-${suffix}`),
          text: "Amar (voice): Hold the deploy.",
          attachments: [],
          modelSelection,
          dispatchMode: { type },
        });
      }
      const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.status === "queued",
      );
      assert.isDefined(queued);

      const refused = yield* Effect.flip(
        orchestrator.dispatch({
          type: "queued-run.edit",
          commandId: CommandId.make("runtime-layer-voice-relay-edit"),
          threadId,
          runId: queued.id,
          text: "Amar (voice): Ship the deploy.",
        }),
      );
      assert.equal(refused._tag, "OrchestratorCommandRejectedError");
      const message = (yield* orchestrator.getThreadProjection(threadId)).messages.find(
        (candidate) => candidate.id === "runtime-layer-voice-relay-edit-queued",
      );
      assert.equal(message?.text, "Amar (voice): Hold the deploy.");
    }),
  );
};
