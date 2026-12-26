import { expect, it } from "@effect/vitest";
import {
  AgentCallId,
  CommandId,
  EnvironmentId,
  MessageId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";

import * as ThreadManagementService from "./ThreadManagementService.ts";

it("keeps a client's message from claiming another sender or a voice relay", () => {
  const command: OrchestrationV2Command = {
    type: "message.dispatch",
    createdBy: "agent",
    creationSource: "mcp",
    commandId: CommandId.make("command:thread-management:message"),
    threadId: ThreadId.make("thread:thread-management:message"),
    messageId: MessageId.make("message:thread-management:message"),
    text: "Ship it.",
    attachments: [],
    dispatchMode: { type: "queue_after_active" },
    senderThreadId: ThreadId.make("thread:voice"),
    linkedSender: {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      threadId: ThreadId.make("thread:elsewhere"),
      title: "Somewhere else",
    },
    scheduledTaskId: ScheduledTaskId.make("task:forged"),
    voiceRelay: { callId: AgentCallId.make("1d6f0c1e-4b7a-4c39-9a51-0e8b9f6d2a10") },
  };

  const stamped = ThreadManagementService.withCreationProvenance(command, {
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).toMatchObject({ createdBy: "user", creationSource: "web", text: "Ship it." });
  expect(stamped).not.toHaveProperty("senderThreadId");
  expect(stamped).not.toHaveProperty("linkedSender");
  expect(stamped).not.toHaveProperty("scheduledTaskId");
  expect(stamped).not.toHaveProperty("voiceRelay");
});
