import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { threadEvent } from "./voiceThreadEvent";

type Thread = Pick<OrchestrationV2ThreadProjection, "messages" | "runs" | "turnItems">;

const tool = (runId: string, toolName: string, input: unknown, status = "completed") => ({
  type: "dynamic_tool",
  runId,
  toolName,
  input,
  status,
});

it("names each run's finished calls to Home, and apart from them its sends still open, which a stop holds back", () => {
  const thread = {
    messages: [],
    runs: [
      { id: "run-1", userMessageId: "m1", status: "interrupted" },
      { id: "run-2", userMessageId: "m2", status: "running" },
    ],
    turnItems: [
      tool("run-1", "mcp__t3-code__t3_voice_relay", { message: "Amar (voice): Has PR 43 merged?" }),
      tool("run-1", "Read", { file_path: "AGENTS.md" }),
      tool("run-1", "mcp__t3-code__t3_home_read", {}, "cancelled"),
      tool("run-1", "mcp__t3-code__t3_voice_relay", { message: "Amar (voice): Hi" }, "failed"),
      tool("run-2", "mcp__t3-code__t3_voice_relay", { message: "Amar (voice): Yo" }, "interrupted"),
      tool("run-2", "mcp__t3-code__t3_voice_relay", { message: "Amar (voice): Yo" }, "running"),
      { type: "assistant_message", runId: "run-1", text: "Asking Home." },
    ],
  } as unknown as Thread;

  expect(threadEvent(thread, 0).runs).toEqual([
    {
      id: "run-1",
      userMessageId: "m1",
      status: "interrupted",
      tools: ['t3_voice_relay with {"message":"Amar (voice): Has PR 43 merged?"}'],
      held: [],
    },
    {
      id: "run-2",
      userMessageId: "m2",
      status: "running",
      tools: [],
      held: [
        't3_voice_relay with {"message":"Amar (voice): Yo"}',
        't3_voice_relay with {"message":"Amar (voice): Yo"}',
      ],
    },
  ]);
});
