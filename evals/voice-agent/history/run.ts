// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a plain script around the Claude Agent SDK, which is promise-based.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { T3_CODE_ORCHESTRATION_INSTRUCTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";
import { buildRuntimeInstructions } from "@t3tools/provider-core/server/runtimeInstructions";
import { endVoiceTurnAfterRelay } from "../../../apps/server/src/orchestration-v2/Adapters/ClaudeVoiceTurn.ts";
import type { Block, Sample, ToolCall, Usage } from "../grade.ts";
import { caseWorld, HISTORY_CASES, type HistoryCase } from "./cases.ts";
import {
  applyOverrides,
  gradeHistorySample,
  renderReport,
  summarizeArm,
  type ArmSummary,
  type GradeOverride,
  type HistorySampleRow,
} from "./grade.ts";
import { createHistoryMcpServer } from "./stubs.ts";

const PROJECT = "apps/mobile/src/features/home-voice/voice-project";
const ARMS = ["ship"];
const WORLDS = ["r4"];

const repo = NodeChildProcess.execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    arm: { type: "string", default: "ship" },
    world: { type: "string", default: "r4" },
    claude: { type: "string" },
    model: { type: "string", default: "opus" },
    effort: { type: "string", default: "low" },
    case: { type: "string" },
    samples: { type: "string", default: "9" },
    resume: { type: "boolean", default: false },
    vs: {
      type: "string",
      default: NodePath.join(repo, "evals/runs/voice-history/r4/summary.json"),
    },
  },
});

const samples = Number(values.samples);
const selectedCases = HISTORY_CASES.filter(
  (c) => !values.case || values.case.split(",").includes(c.id),
);
const effort = values.effort as "low" | "medium" | "high" | "xhigh" | "max";
if (
  !values.out ||
  !ARMS.includes(values.arm) ||
  !WORLDS.includes(values.world) ||
  !selectedCases.length ||
  !Number.isSafeInteger(samples) ||
  samples < 1
) {
  throw new Error(
    "Use --out <dir> [--arm ship] [--world r4] [--claude <executable>] [--model opus] [--effort low] [--case <ids>] [--samples <n>] [--resume] [--vs <r4 summary.json>].",
  );
}
const { arm } = values;

// Claude Code skips CLAUDE.md under /tmp/claude-<uid>, the sandbox's temp directory.
const tmpBase = NodeOS.tmpdir().includes("/tmp/claude-") ? "/tmp" : NodeOS.tmpdir();

async function copyVoiceProject(): Promise<string> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(tmpBase, "voice-"));
  await NodeFSP.cp(NodePath.join(repo, PROJECT), dir, { recursive: true });
  return dir;
}

const env: Record<string, string | undefined> = {
  ...process.env,
  ENABLE_TOOL_SEARCH: "false",
  ENABLE_CLAUDEAI_MCP_SERVERS: "false",
};
// Subscription login only: never let a key in the environment bill the API.
for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE"]) delete env[name];

async function runSample(historyCase: HistoryCase, cwd: string): Promise<Sample> {
  const calls: ToolCall[] = [];
  const blocks: Array<{ -readonly [K in keyof Block]: Block[K] }> = [];
  let sentAt = 0;
  let sessionUp = () => {};
  const up = new Promise<void>((resolve) => (sessionUp = resolve));

  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    await up;
    sentAt = performance.now();
    yield {
      type: "user",
      message: { role: "user", content: historyCase.line },
      parent_tool_use_id: null,
    };
  }

  const session = query({
    prompt: prompt(),
    options: {
      cwd,
      model: values.model,
      effort,
      settingSources: ["project"],
      includePartialMessages: true,
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      thinking: { type: "adaptive", display: "summarized" },
      env,
      mcpServers: { "t3-code": createHistoryMcpServer({ calls, world: caseWorld(historyCase) }) },
      hooks: { PostToolUse: [endVoiceTurnAfterRelay] },
      ...(values.claude ? { pathToClaudeCodeExecutable: values.claude } : {}),
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append:
          buildRuntimeInstructions({ harness: "Claude Code" }) + T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      },
    },
  });

  await session.initializationResult();
  sessionUp();

  let offset = 0;
  let message = -1;
  let model = "";
  let usage: Usage | undefined;
  for await (const event of session) {
    if (event.type === "system" && event.subtype === "init") {
      model = event.model;
      if (event.apiKeySource !== "none") {
        session.close();
        throw new Error(`Refusing to run on ${event.apiKeySource}; use a subscription login.`);
      }
    }
    if (event.type === "result") {
      // A quota or API error must never be graded as the agent's answer.
      if (event.is_error) {
        const detail = event.subtype === "success" ? event.result : event.errors.join("; ");
        session.close();
        throw new Error(`Claude Code returned an error result: ${detail || event.subtype}`);
      }
      usage = {
        input: event.usage.input_tokens,
        output: event.usage.output_tokens,
        cacheRead: event.usage.cache_read_input_tokens ?? 0,
        cacheCreation: event.usage.cache_creation_input_tokens ?? 0,
      };
      break;
    }
    if (event.type !== "stream_event") continue;
    const at = Math.round(performance.now() - sentAt);
    const stream = event.event;
    if (stream.type === "message_start") {
      offset = blocks.length;
      message += 1;
    }
    if (stream.type === "content_block_start") {
      const block = stream.content_block;
      if (block.type === "text" || block.type === "thinking" || block.type === "tool_use") {
        blocks[offset + stream.index] = {
          type: block.type,
          startedAt: at,
          text: "",
          tool: block.type === "tool_use" ? block.name : undefined,
          message,
        };
      }
    }
    if (stream.type === "content_block_delta") {
      const block = blocks[offset + stream.index];
      const delta =
        stream.delta.type === "text_delta"
          ? stream.delta.text
          : stream.delta.type === "thinking_delta"
            ? stream.delta.thinking
            : "";
      if (block && delta) {
        block.text += delta;
        if (block.firstCharAt === undefined && delta.trim()) block.firstCharAt = at;
      }
    }
  }
  session.close();
  return { model, blocks: blocks.filter(Boolean), calls, usage };
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await NodeFSP.readFile(file, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

const caseById = new Map(HISTORY_CASES.map((c) => [c.id, c]));
const regrade = (row: HistorySampleRow) => {
  const historyCase = caseById.get(row.id);
  if (!historyCase) throw new Error(`Unknown case in results: ${row.id}`);
  const { model, blocks, calls, usage } = row;
  return gradeHistorySample(row.arm, historyCase, row.sample, { model, blocks, calls, usage });
};

await NodeFSP.mkdir(values.out, { recursive: true });
const startedAt = performance.now();
const resultsPath = NodePath.join(values.out, `${arm}.results.json`);
const rows: HistorySampleRow[] = values.resume
  ? ((await readJson<HistorySampleRow[]>(resultsPath)) ?? []).map(regrade)
  : [];
const done = new Set(rows.map((row) => `${row.id}:${row.sample}`));

for (const historyCase of selectedCases) {
  for (let sample = 1; sample <= samples; sample++) {
    if (done.has(`${historyCase.id}:${sample}`)) continue;
    const cwd = await copyVoiceProject();
    try {
      const row = gradeHistorySample(arm, historyCase, sample, await runSample(historyCase, cwd));
      rows.push(row);
      await NodeFSP.writeFile(resultsPath, JSON.stringify(rows, null, 2));
      const tools = row.calls.map((call) => call.name.replace(/^t3_(home_)?/, "")).join(",");
      console.log(
        `${historyCase.id} #${sample}: ${row.outcome} tools=[${tools}] heard=${JSON.stringify(row.heard)}`,
      );
    } finally {
      await NodeFSP.rm(cwd, { recursive: true, force: true });
    }
  }
}
await NodeFSP.writeFile(resultsPath, JSON.stringify(rows, null, 2));

const overrides =
  (await readJson<GradeOverride[]>(NodePath.join(values.out, "overrides.json"))) ?? [];
const summary = summarizeArm(HISTORY_CASES, applyOverrides(rows, overrides));

async function readBaseline(file: string) {
  const arms = (await readJson<{ readonly arms: Readonly<Record<string, ArmSummary>> }>(file))
    ?.arms;
  const armName = arms?.v3r4 ? "v3r4" : Object.keys(arms ?? {}).at(-1);
  const baseline = armName === undefined ? undefined : arms?.[armName];
  if (baseline === undefined) return undefined;
  const tools = baseline.overall.toolCallsPerSample;
  return {
    label: `\`${armName}\` (${NodePath.basename(NodePath.dirname(file))})`,
    summary: {
      ...baseline,
      overall: {
        ...baseline.overall,
        // r4 relayed with t3_home_send; the voice agent now relays with t3_voice_relay.
        toolCallsPerSample: { t3_voice_relay: tools.t3_home_send ?? 0, ...tools },
      },
    },
  };
}

const name = NodePath.basename(values.out);
await NodeFSP.writeFile(
  NodePath.join(values.out, "summary.json"),
  JSON.stringify(
    {
      model: rows[0]?.model ?? values.model,
      effort,
      world: values.world,
      wallMs: Math.round(performance.now() - startedAt),
      overridesCount: overrides.length,
      arms: { [arm]: summary },
    },
    null,
    2,
  ),
);
await NodeFSP.writeFile(
  NodePath.join(values.out, "report.md"),
  renderReport({
    title: `Voice history eval (${name})`,
    arm,
    summary,
    vs: await readBaseline(values.vs),
    cases: HISTORY_CASES,
    overrides,
  }),
);
console.log(`Wrote ${rows.length} rows, summary.json and report.md to ${values.out}`);
