import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts";

import type { AgentReply, VoiceRun, VoiceSpeechEvent } from "./voiceSpeech";

const MCP_TOOL = /^mcp__.+?__(.+)$/;
/** A call that failed or was cancelled sent nothing; one the stop cut off may have. */
const WENT_OUT: ReadonlySet<string> = new Set(["running", "waiting", "completed", "interrupted"]);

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

/** Each run with the MCP calls it made, which are the ones that reach past the call: to Home. */
function voiceRuns(
  runs: OrchestrationV2ThreadProjection["runs"],
  items: OrchestrationV2ThreadProjection["turnItems"],
): ReadonlyArray<VoiceRun> {
  const tools = new Map<string, Array<string>>();
  for (const item of items) {
    if (item.type !== "dynamic_tool" || item.runId === null || !WENT_OUT.has(item.status)) continue;
    const name = MCP_TOOL.exec(item.toolName ?? "")?.[1];
    if (name === undefined) continue;
    const calls = tools.get(item.runId) ?? [];
    const cut = item.status === "interrupted" ? " (cut off, so it may not have gone through)" : "";
    calls.push(`${name} with ${JSON.stringify(item.input)}${cut}`);
    tools.set(item.runId, calls);
  }
  return runs.map((run) => ({
    id: run.id,
    userMessageId: run.userMessageId,
    status: run.status,
    tools: tools.get(run.id) ?? [],
  }));
}
