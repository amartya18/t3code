import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts";

import type { AgentReply, VoiceRun, VoiceSpeechEvent } from "./voiceSpeech";

const MCP_TOOL = /^mcp__.+?__(.+)$/;
const HELD: ReadonlySet<string> = new Set(["running", "waiting", "interrupted"]);

export function threadEvent(
  thread: Pick<OrchestrationV2ThreadProjection, "messages" | "runs" | "turnItems">,
  atMs: number,
): Extract<VoiceSpeechEvent, { type: "thread" }> {
  return {
    type: "thread",
    replies: voiceReplies(thread.messages),
    userMessageIds: new Set(
      thread.messages.filter((message) => message.role === "user").map((message) => message.id),
    ),
    runs: voiceRuns(thread.runs, thread.turnItems),
    atMs,
  };
}

export function voiceReplies(
  messages: OrchestrationV2ThreadProjection["messages"],
): ReadonlyArray<AgentReply> {
  return messages
    .filter((message) => message.role === "assistant" && message.notification === undefined)
    .map((message) => ({
      id: message.id,
      text: message.text,
      streaming: message.streaming,
      runId: message.runId,
    }));
}

function voiceRuns(
  runs: OrchestrationV2ThreadProjection["runs"],
  items: OrchestrationV2ThreadProjection["turnItems"],
): ReadonlyArray<VoiceRun> {
  const tools = new Map<string, Array<string>>();
  const held = new Map<string, Array<string>>();
  for (const item of items) {
    if (item.type !== "dynamic_tool" || item.runId === null) continue;
    const name = MCP_TOOL.exec(item.toolName ?? "")?.[1];
    if (name === undefined) continue;
    const call = `${name} with ${JSON.stringify(item.input)}`;
    if (item.status === "completed") add(tools, item.runId, call);
    else if (name === "t3_voice_relay" && HELD.has(item.status)) add(held, item.runId, call);
  }
  return runs.map((run) => ({
    id: run.id,
    userMessageId: run.userMessageId,
    status: run.status,
    tools: tools.get(run.id) ?? [],
    held: held.get(run.id) ?? [],
  }));
}

function add(calls: Map<string, Array<string>>, runId: string, call: string) {
  calls.set(runId, [...(calls.get(runId) ?? []), call]);
}
