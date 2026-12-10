import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import type { VoiceRun, VoiceSpeechEvent } from "./voiceSpeechTypes";

type Thread = Pick<OrchestrationV2ThreadProjection, "messages" | "runs" | "turnItems">;
type TurnItem = Thread["turnItems"][number];

const MCP_TOOL = /^mcp__.+?__(.+)$/;
const HELD: ReadonlySet<string> = new Set(["running", "waiting", "interrupted"]);
const TOOL_ITEMS: ReadonlySet<TurnItem["type"]> = new Set([
  "dynamic_tool",
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
]);

export function threadEvent(thread: Thread): Extract<VoiceSpeechEvent, { type: "thread" }> {
  const runs = thread.runs.map((run) => voiceRun(run, thread.turnItems));
  const unspoken = unspokenReplies(thread.turnItems, runs);
  return {
    type: "thread",
    replies: thread.messages.flatMap(({ id, role, text, streaming, runId, notification }) =>
      role === "assistant" && notification === undefined && !unspoken.has(id)
        ? { id, text, streaming, runId }
        : [],
    ),
    userMessageIds: new Set(
      thread.messages.flatMap((message) => (message.role === "user" ? message.id : [])),
    ),
    runs,
  };
}

/**
 * Replies written after a tool call that Amar must not hear yet or ever. Such a reply
 * is said only before a relay, or as the answer once its run completes; one before another
 * look, or in a run Amar stopped, is dropped. Left out of the replies, a reply is never
 * spoken or reported unheard.
 */
function unspokenReplies(
  items: Thread["turnItems"],
  runs: ReadonlyArray<VoiceRun>,
): ReadonlySet<string> {
  const unspoken = new Set<string>();
  const sinceTool = new Map<string, Array<string>>();
  const steps = items
    .filter((item) => item.type === "assistant_message" || TOOL_ITEMS.has(item.type))
    .sort((left, right) => left.ordinal - right.ordinal);
  for (const item of steps) {
    if (item.runId === null) continue;
    if (item.type === "assistant_message") {
      sinceTool.get(item.runId)?.push(item.messageId);
      continue;
    }
    if (toolName(item) !== "t3_voice_relay") {
      for (const id of sinceTool.get(item.runId) ?? []) unspoken.add(id);
    }
    sinceTool.set(item.runId, []);
  }
  for (const run of runs) {
    if (run.status !== "completed") for (const id of sinceTool.get(run.id) ?? []) unspoken.add(id);
  }
  return unspoken;
}

function toolName(item: TurnItem): string | undefined {
  return item.type === "dynamic_tool" ? MCP_TOOL.exec(item.toolName ?? "")?.[1] : undefined;
}

function voiceRun(run: Thread["runs"][number], items: Thread["turnItems"]): VoiceRun {
  const tools: string[] = [];
  const held: string[] = [];
  for (const item of items) {
    if (item.type !== "dynamic_tool" || item.runId !== run.id) continue;
    const name = toolName(item);
    const call = `${name} with ${JSON.stringify(item.input)}`;
    if (name !== undefined && item.status === "completed") tools.push(call);
    else if (name === "t3_voice_relay" && HELD.has(item.status)) held.push(call);
  }
  return { id: run.id, userMessageId: run.userMessageId, status: run.status, tools, held };
}
