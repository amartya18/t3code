import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import type { VoiceRun, VoiceSpeechEvent } from "./voiceSpeechTypes";

type Thread = Pick<OrchestrationV2ThreadProjection, "messages" | "runs" | "turnItems">;

const MCP_TOOL = /^mcp__.+?__(.+)$/;
const HELD: ReadonlySet<string> = new Set(["running", "waiting", "interrupted"]);

export function threadEvent(thread: Thread): Extract<VoiceSpeechEvent, { type: "thread" }> {
  return {
    type: "thread",
    replies: thread.messages.flatMap(({ id, role, text, streaming, runId, notification }) =>
      role === "assistant" && notification === undefined ? { id, text, streaming, runId } : [],
    ),
    userMessageIds: new Set(
      thread.messages.flatMap((message) => (message.role === "user" ? message.id : [])),
    ),
    runs: thread.runs.map((run) => voiceRun(run, thread.turnItems)),
  };
}

function voiceRun(run: Thread["runs"][number], items: Thread["turnItems"]): VoiceRun {
  const tools: string[] = [];
  const held: string[] = [];
  for (const item of items) {
    if (item.type !== "dynamic_tool" || item.runId !== run.id) continue;
    const name = MCP_TOOL.exec(item.toolName ?? "")?.[1];
    const call = `${name} with ${JSON.stringify(item.input)}`;
    if (name !== undefined && item.status === "completed") tools.push(call);
    else if (name === "t3_voice_relay" && HELD.has(item.status)) held.push(call);
  }
  return { id: run.id, userMessageId: run.userMessageId, status: run.status, tools, held };
}
