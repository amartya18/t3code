import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import type { HomeSearchMatch } from "@t3tools/contracts";
import { z } from "zod";
import { replyPreview } from "../../../apps/server/src/home/agentStatus.ts";
import {
  HOME_SEARCH_CANDIDATES,
  HOME_SEARCH_DEFAULT_LIMIT,
  homeSearchStems,
  rankHomeSearch,
} from "../../../apps/server/src/home/homeSearch.ts";
import { advertisedJsonSchema } from "../../../apps/server/src/mcp/advertisedJsonSchema.ts";
import { HomeToolkit } from "../../../apps/server/src/mcp/toolkits/home/tools.ts";
import type { ToolCall } from "../grade.ts";
import type { HistoryWorld, WorldChild, WorldHomeMessage } from "./world.ts";

type WorldThreadMessage = Omit<WorldHomeMessage, "from"> & { readonly from: "user" | "thread" };

const RECENT_LIMIT = 5;

const RELAY_RESULT = {
  environmentId: "env-1",
  threadId: "home:1",
  link: "[Home](t3://thread/env-1/home:1)",
  messageId: "message-1",
  runId: "run-1",
  delivery: "started",
};

const threadLink = (environmentId: string, threadId: string, title: string) =>
  `[${title}](t3://thread/${environmentId}/${threadId})`;

const newestCompleted = (left: WorldChild, right: WorldChild) =>
  (right.completedAt ?? "").localeCompare(left.completedAt ?? "");

const clamp = (value: unknown, fallback: number, max: number) =>
  Math.min(max, Math.max(1, Math.floor(typeof value === "number" ? value : fallback)));

const optionalNumber = (value: unknown) => (typeof value === "number" ? value : undefined);

function paginate<T extends { readonly position: number }>(
  items: ReadonlyArray<T>,
  limit: number,
  beforePosition: number | undefined,
  afterPosition?: number | undefined,
) {
  if (beforePosition === undefined && afterPosition !== undefined) {
    const page = items.filter((item) => item.position > afterPosition).slice(0, limit);
    const first = page[0];
    return {
      page,
      earlierPosition: first !== undefined && first !== items[0] ? first.position : null,
    };
  }
  const eligible =
    beforePosition === undefined ? items : items.filter((item) => item.position < beforePosition);
  const start = Math.max(0, eligible.length - limit);
  const page = eligible.slice(start);
  return { page, earlierPosition: start > 0 ? (page[0]?.position ?? null) : null };
}

export function runHomeRead(world: HistoryWorld, input: Readonly<Record<string, unknown>>) {
  const full = input.fullChildren === true;
  const { page, earlierPosition } = paginate(
    world.messages,
    clamp(input.limit, 5, 50),
    optionalNumber(input.beforePosition),
  );
  const having = (status: WorldChild["status"]) =>
    world.children.filter((child) => child.status === status);
  const toChild = (child: WorldChild) => {
    const last = child.messages.findLast((m) => m.text.trim() !== "");
    return {
      environmentId: world.environmentId,
      threadId: child.threadId,
      title: child.title,
      link: threadLink(world.environmentId, child.threadId, child.title),
      status: child.status,
      attention: child.attention,
      completedAt: child.completedAt,
      latestReply: last === undefined ? null : replyPreview(last.text, full),
    };
  };
  return {
    environmentId: world.environmentId,
    environmentLabel: world.environmentLabel,
    agent: {
      threadId: world.homeThreadId,
      link: threadLink(world.environmentId, world.homeThreadId, "Home"),
      status: world.homeStatus,
      attention: null,
      messages: page.map((m) => ({
        position: m.position,
        from: m.from,
        at: m.at,
        text: replyPreview(m.text, true),
        ...(m.streaming ? { streaming: true as const } : {}),
      })),
      earlierPosition,
      children: {
        running: having("running").map(toChild),
        waiting: having("waiting").map(toChild),
        failed: having("failed").toSorted(newestCompleted).slice(0, RECENT_LIMIT).map(toChild),
        recentlyFinished: having("finished")
          .toSorted(newestCompleted)
          .slice(0, RECENT_LIMIT)
          .map(toChild),
      },
    },
  };
}

/** As the server stores them: in a child, Home's messages are user messages. */
function homeThreads(world: HistoryWorld): ReadonlyArray<{
  readonly threadId: string;
  readonly title: string;
  readonly status: string;
  readonly messages: ReadonlyArray<WorldHomeMessage | WorldThreadMessage>;
}> {
  return [
    {
      threadId: world.homeThreadId,
      title: "Home",
      status: world.homeStatus,
      messages: world.messages,
    },
    ...world.children.map((child) => ({
      threadId: child.threadId,
      title: child.title,
      status: child.status,
      messages: child.messages.map((m) => ({
        ...m,
        from: m.from === "home" ? ("user" as const) : ("thread" as const),
      })),
    })),
  ];
}

/** Mirrors `HomeService.readThread`. */
export function runHomeThreadRead(world: HistoryWorld, input: Readonly<Record<string, unknown>>) {
  const thread = homeThreads(world).find((item) => item.threadId === input.threadId);
  if (thread === undefined) {
    return { error: `Thread "${String(input.threadId)}" is not one of Home's threads.` };
  }
  const { page, earlierPosition } = paginate(
    thread.messages,
    clamp(input.limit, 10, 20),
    optionalNumber(input.beforePosition),
    optionalNumber(input.afterPosition),
  );
  return {
    threadId: thread.threadId,
    title: thread.title,
    status: thread.status,
    messages: page.map((m) => ({
      position: m.position,
      from: m.from,
      at: m.at,
      text: replyPreview(m.text, true),
      ...(m.streaming ? { streaming: true as const } : {}),
    })),
    earlierPosition,
  };
}

/** Mirrors `HomeService.search`: candidates the way `ThreadSearch.messagesHolding` picks them, then the real ranker. */
export function runHomeSearch(world: HistoryWorld, input: Readonly<Record<string, unknown>>) {
  const query = String(input.query ?? "");
  const oldest = input.oldest === true;
  const stems = homeSearchStems(query);
  const docs: ReadonlyArray<HomeSearchMatch> = homeThreads(world).flatMap((thread) =>
    thread.messages
      .filter((m) => !m.streaming && m.text.trim() !== "")
      .map((m) => ({
        threadId: thread.threadId as HomeSearchMatch["threadId"],
        title: thread.title,
        position: m.position,
        from: m.from,
        at: m.at,
        text: m.text,
      })),
  );
  const held = (doc: HomeSearchMatch) => {
    const haystack = `${doc.title} ${doc.text}`.toLowerCase();
    return stems.filter((stem) => haystack.includes(stem)).length;
  };
  const candidates = docs
    .map((doc) => ({ doc, held: held(doc) }))
    .filter((entry) => entry.held > 0)
    .toSorted(
      (left, right) =>
        right.held - left.held || (oldest ? 1 : -1) * left.doc.at.localeCompare(right.doc.at),
    )
    .slice(0, HOME_SEARCH_CANDIDATES)
    .map((entry) => entry.doc);
  return {
    matches: rankHomeSearch(
      candidates,
      query,
      clamp(input.limit, HOME_SEARCH_DEFAULT_LIMIT, 10),
      oldest,
    ),
  };
}

type Run = (world: HistoryWorld, input: Readonly<Record<string, unknown>>) => object;

const RUNS = {
  t3_home_read: runHomeRead,
  t3_home_search: runHomeSearch,
  t3_home_thread_read: runHomeThreadRead,
  t3_voice_relay: () => RELAY_RESULT,
} satisfies Readonly<Record<string, Run>>;

export type VoiceTool = keyof typeof RUNS;
export const VOICE_TOOLS = Object.keys(RUNS) as ReadonlyArray<VoiceTool>;

export function createHistoryMcpServer(opts: {
  readonly calls: ToolCall[];
  readonly world: HistoryWorld;
}) {
  return createSdkMcpServer({
    name: "t3-code",
    tools: VOICE_TOOLS.map((name) => {
      const real = HomeToolkit.tools[name];
      const schema = z.fromJSONSchema(advertisedJsonSchema(real)) as z.ZodObject;
      return tool(name, real.description ?? "", schema.shape, async (input) => {
        const result: object = RUNS[name](opts.world, input);
        const failed = "error" in result;
        const text = JSON.stringify(
          failed ? { code: "orchestration_error", message: result.error } : result,
        );
        opts.calls.push({ name, input, resultChars: text.length });
        return { content: [{ type: "text", text }], ...(failed ? { isError: true } : {}) };
      });
    }),
  });
}
