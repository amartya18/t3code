import type { LiveVoiceEvent } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const liveModel = "gpt-live-1.1-codex";

const window = Schema.Struct({
  usedPercent: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 99 })),
  windowDurationMins: Schema.NullOr(Schema.Number),
});
const bucket = Schema.Struct({
  primary: Schema.NullOr(window),
  secondary: Schema.NullOr(window),
  rateLimitReachedType: Schema.Null,
  spendControlReached: Schema.Literal(false),
  credits: Schema.Struct({
    hasCredits: Schema.Literal(false),
    unlimited: Schema.Literal(false),
    balance: Schema.String.check(Schema.isPattern(/^0+(?:\.0+)?$/)),
  }),
  individualLimit: Schema.NullOr(
    Schema.Struct({ remainingPercent: Schema.Number.check(Schema.isGreaterThan(0)) }),
  ),
  planType: Schema.Literal("prolite"),
});
const included = Schema.Struct({
  ordinaryUsageAllowed: Schema.Literal(true),
  rateLimits: bucket,
  rateLimitsByLimitId: Schema.Record(Schema.String, bucket),
});
export function requireIncludedUsage(value: unknown) {
  const usage = Schema.decodeUnknownSync(included)(value);
  const weekly = usage.rateLimits.primary;
  if (weekly?.windowDurationMins !== 10080 || weekly.usedPercent >= 50) throw new Error();
  for (const [id, limit] of Object.entries(usage.rateLimitsByLimitId)) {
    if (/live|voice|realtime/i.test(id) && (!limit.primary || limit.primary.usedPercent >= 50))
      throw new Error();
  }
}

export type LiveEvent =
  | Exclude<LiveVoiceEvent, { type: "ended" }>
  | { type: "handoff"; id: string; text: string };
export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
  return value as Record<string, unknown>;
}

export class RealtimeSession {
  private phase: "setup" | "starting" | "started" | "connected" = "setup";
  private readonly seen = new Set<string>();
  private readonly pending: Array<{ type: "handoff"; id: string; text: string }> = [];
  private turn: { id: string; blocked: boolean } | undefined;

  start() {
    this.phase = "starting";
  }

  get waiting() {
    return (
      this.phase === "starting" ||
      this.phase === "started" ||
      this.turn !== undefined ||
      this.pending.length > 0
    );
  }

  receive(method: string, params: Record<string, unknown>): LiveEvent | undefined {
    switch (method) {
      case "account/rateLimits/updated":
        if (
          !Schema.is(bucket)(params.rateLimits) ||
          (params.rateLimits.primary?.usedPercent ?? 100) >= 50
        )
          throw new Error();
        break;
      case "account/updated":
        if (params.authMode !== "chatgpt" || params.planType !== "prolite") throw new Error();
        break;
      case "thread/realtime/started":
        if (
          this.phase !== "starting" ||
          params.version !== "v3" ||
          (params.model != null && params.model !== liveModel)
        )
          throw new Error();
        this.phase = "started";
        break;
      case "thread/realtime/sdp":
        if (this.phase !== "started" || typeof params.sdp !== "string") throw new Error();
        this.phase = "connected";
        return { type: "answer", sdp: params.sdp };
      case "thread/realtime/itemAdded": {
        const item = record(params.item);
        if (item.type !== "handoff_request") break;
        const { handoff_id: id, input_transcript: text } = item;
        if (
          this.phase !== "connected" ||
          typeof id !== "string" ||
          !id ||
          typeof text !== "string" ||
          !text.trim() ||
          text.length > 8000
        )
          throw new Error();
        if (this.seen.has(id)) break;
        this.seen.add(id);
        this.pending.push({ type: "handoff", id, text });
        break;
      }
      case "turn/started": {
        const id = record(params.turn).id;
        if (this.phase !== "connected" || this.turn || typeof id !== "string") throw new Error();
        this.turn = { id, blocked: false };
        break;
      }
      case "hook/started":
      case "hook/completed": {
        const run = record(params.run);
        if (!this.turn || this.turn.id !== params.turnId || run.eventName !== "userPromptSubmit")
          throw new Error();
        if (method === "hook/completed") {
          if (run.status !== "blocked") throw new Error();
          this.turn.blocked = true;
        }
        break;
      }
      case "turn/completed": {
        const next = this.pending.shift();
        if (!next || !this.turn?.blocked || this.turn.id !== record(params.turn).id)
          throw new Error();
        this.turn = undefined;
        return next;
      }
      case "thread/realtime/transcript/done": {
        const { role, text } = params;
        if ((role === "user" || role === "assistant") && typeof text === "string" && text.trim())
          return { type: "transcript", role, text };
        break;
      }
      case "thread/tokenUsage/updated":
        if (record(record(params.tokenUsage).total).totalTokens !== 0) throw new Error();
        break;
      case "item/started":
      case "item/completed":
        if (record(params.item).type !== "userMessage") throw new Error();
        break;
      case "thread/realtime/closed":
      case "thread/realtime/error":
      case "error":
        throw new Error();
    }
  }
}
