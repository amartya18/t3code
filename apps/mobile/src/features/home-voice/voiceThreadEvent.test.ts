import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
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
      tool("run-1", "t3-code.t3_voice_relay", { message: "Amar (voice): Has PR 43 merged?" }),
      tool("run-1", "Read", { file_path: "AGENTS.md" }),
      tool("run-1", "mcp__t3-code__t3_home_read", {}, "cancelled"),
      tool("run-1", "mcp__t3-code__t3_voice_relay", { message: "Amar (voice): Hi" }, "failed"),
      tool("run-2", "t3-code.t3_voice_relay", { message: "Amar (voice): Yo" }, "interrupted"),
      tool("run-2", "mcp__t3-code__t3_voice_relay", { message: "Amar (voice): Yo" }, "running"),
      { type: "assistant_message", runId: "run-1", text: "Asking Home." },
    ],
  } as unknown as Thread;

  expect(threadEvent(thread).runs).toEqual([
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

it.each(["mcp__t3-code__", "t3-code."])(
  "keeps speech before a %s relay and drops speech between lookups",
  (prefix) => {
    const reply = (id: string, runId: string, ordinal: number) => [
      { id, role: "assistant", text: id, streaming: false, runId },
      { type: "assistant_message", runId, ordinal, messageId: id },
    ];
    const look = (runId: string, ordinal: number, name: string) => ({
      ...tool(runId, `${prefix}${name}`, {}, "running"),
      ordinal,
    });
    const steps = [
      reply("Let me check.", "run-1", 1),
      [look("run-1", 2, "t3_home_read")],
      reply("Port 3105 is Linden's. Searching.", "run-1", 3),
      [look("run-1", 4, "t3_home_search")],
      reply("Kestrel is on 3104.", "run-1", 5),
      reply("Let me check again.", "run-2", 6),
      [look("run-2", 7, "t3_home_read")],
      reply("Asking Home about the audit.", "run-2", 8),
      [look("run-2", 9, "t3_voice_relay")],
    ].flat();
    const said = (status: string) =>
      threadEvent({
        messages: steps.filter((step) => "role" in step),
        runs: [
          { id: "run-1", userMessageId: "m1", status },
          { id: "run-2", userMessageId: "m2", status: "running" },
        ],
        turnItems: steps.filter((step) => "type" in step),
      } as unknown as Thread).replies.map((spoken) => spoken.id);

    for (const status of ["running", "interrupted"]) {
      expect(said(status)).toEqual([
        "Let me check.",
        "Let me check again.",
        "Asking Home about the audit.",
      ]);
    }
    expect(said("completed")).toEqual([
      "Let me check.",
      "Kestrel is on 3104.",
      "Let me check again.",
      "Asking Home about the audit.",
    ]);
  },
);
