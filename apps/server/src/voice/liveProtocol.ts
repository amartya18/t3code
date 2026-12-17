import type { LiveVoiceEvent } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const liveModel = "gpt-live-1.1-codex";

const window = Schema.Struct({
  usedPercent: Schema.Number.check(
    Schema.isBetween({ minimum: 0, maximum: 100, exclusiveMaximum: true }),
  ),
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

export class LiveFailure extends Schema.TaggedError<LiveFailure>()("LiveFailure", {
  kind: Schema.Literals([
    "protocol",
    "realtime",
    "reply",
    "exit",
    "unreadable",
    "timeout",
    "allowance",
    "guard",
    "changed",
    "takeover",
    "cap",
  ]),
  method: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
}) {}
export const isLiveFailure = Schema.is(LiveFailure);

export const methodName = (value: unknown) =>
  typeof value === "string" && /^[\w/.-]{1,64}$/.test(value) ? value : "unknown";

// Provider errors can contain addresses, account details or speech.
// List overlapping Codex CLI 0.177.4 phrases most specific first.
const knownPhrases = [
  "realtime websocket closed unexpectedly without a status code",
  "realtime sideband session ended while reconnecting",
  "realtime sideband websocket retry loop exhausted",
  "realtime session ended before session.started",
  "timed out closing realtime sideband transport",
  "realtime sideband websocket connect failed",
  "realtime conversation transport closed",
  "failed to connect realtime websocket",
  "failed to connect realtime sideband",
  "realtime websocket closed unexpectedly",
  "realtime stream error event received",
  "realtime websocket event stream ended",
  "realtime websocket handshake failed",
  "realtime websocket receive failed",
  "realtime websocket read failed",
  "realtime websocket send failed",
  "live sideband transport lost",
  "realtime websocket closed",
  "realtime hangup timed out",
  "realtime stream closed",
];
const knownWords = ["maximum duration", "usage limit", "rate limit", "expired", "timed out"];

export const safeText = (value: unknown) => {
  if (typeof value !== "string") return undefined;
  if (/^[a-z_]{1,32}$/.test(value)) return value;
  const lower = value.toLowerCase();
  const phrase = knownPhrases.find((known) => lower.includes(known));
  const code = phrase && /\bcode=(\d{3,4})\b/.exec(value)?.[1];
  const status = phrase && /\b(?:HTTP error:|unexpected status) (\d{3})\b/.exec(value)?.[1];
  const known = [
    phrase,
    code && `code ${code}`,
    status && `status ${status}`,
    ...knownWords.filter((word) => lower.includes(word) && !phrase?.includes(word)),
  ].filter(Boolean);
  const withheld = `withheld, ${value.length} chars`;
  return known.length ? `${withheld}: ${known.join(", ")}` : withheld;
};

const usedOf = (window: { usedPercent: number; windowDurationMins: number | null } | null) =>
  window ? `${Math.round(window.usedPercent)}% of ${window.windowDurationMins ?? "?"} min` : "none";

export function requireIncludedUsage(value: unknown) {
  const method = "account/rateLimits/read";
  const decoded = Schema.decodeUnknownOption(included)(value);
  if (decoded._tag === "None")
    throw new LiveFailure({ kind: "allowance", method, detail: "shape" });
  const usage = decoded.value;
  const weekly = usage.rateLimits.primary;
  if (weekly?.windowDurationMins !== 10080)
    throw new LiveFailure({ kind: "allowance", method, detail: `weekly ${usedOf(weekly)}` });
  for (const [id, limit] of Object.entries(usage.rateLimitsByLimitId)) {
    if (/live|voice|realtime/i.test(id) && !limit.primary)
      throw new LiveFailure({
        kind: "allowance",
        method,
        detail: `${methodName(id)} none`,
      });
  }
}

/** Keeps the first failure of one call, ignoring what its own cleanup sets off. */
export class LiveTrace {
  stage = () => "setup";
  private first: { failure: LiveFailure; atMs: number; stage: string } | undefined;
  private answeredAtMs: number | undefined;
  private frozen = false;

  private readonly startedAtMs: number;

  constructor(startedAtMs: number) {
    this.startedAtMs = startedAtMs;
  }

  readonly note = (failure: LiveFailure) =>
    Effect.map(Clock.currentTimeMillis, (atMs) => {
      if (this.frozen || this.first) return;
      this.first = { failure, atMs, stage: this.stage() };
    });

  readonly fail = (failure: LiveFailure) =>
    Effect.andThen(this.note(failure), Effect.fail(failure));

  readonly answered = Effect.map(Clock.currentTimeMillis, (atMs) => {
    this.answeredAtMs ??= atMs;
  });

  freeze() {
    this.frozen = true;
  }

  report(fallback: LiveFailure | string) {
    return Effect.map(Clock.currentTimeMillis, (nowMs) => {
      const { atMs = nowMs, stage = this.stage() } = this.first ?? {};
      const failure = this.first?.failure ?? (isLiveFailure(fallback) ? fallback : undefined);
      return {
        reason: failure?.kind ?? String(fallback),
        method: failure?.method,
        detail: failure?.detail,
        stage,
        elapsedMs: atMs - this.startedAtMs,
        answerMs:
          this.answeredAtMs === undefined ? undefined : this.answeredAtMs - this.startedAtMs,
      };
    });
  }
}

export type LiveEvent =
  | Exclude<LiveVoiceEvent, { type: "ended" }>
  | { type: "handoff"; id: string; text: string };
export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
  return value as Record<string, unknown>;
}

function errorCode(info: unknown) {
  if (typeof info !== "object" || info === null) return info == null ? undefined : methodName(info);
  const [name, value] = Object.entries(info)[0] ?? [];
  const status = (value as { httpStatusCode?: unknown } | undefined)?.httpStatusCode;
  return `${methodName(name)}${typeof status === "number" ? ` ${status}` : ""}`;
}

export class RealtimeSession {
  private phase: "setup" | "starting" | "started" | "connected" = "setup";
  private readonly seen = new Set<string>();
  private readonly pending: Array<{ type: "handoff"; id: string; text: string } | undefined> = [];
  // Codex CLI 0.177.4 sends no result for client-managed handoffs, so the realtime model
  // can retry the same request with a new handoff ID. V3 doesn't link handoffs to utterances,
  // so new user speech resets deduplication.
  private readonly asked = new Set<string>();
  private withheld = 0;
  private sawUserDelta = false;
  private turn: { id: string; blocked: boolean } | undefined;

  start() {
    this.phase = "starting";
  }

  get stage() {
    const turn = this.turn ? ", handoff turn" : "";
    const pending = this.pending.length ? `, ${this.pending.length} handoff waiting` : "";
    const withheld = this.withheld ? `, repeats withheld: ${this.withheld}` : "";
    return this.phase + turn + pending + withheld;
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
    try {
      return this.read(method, params);
    } catch (error) {
      throw isLiveFailure(error)
        ? error
        : new LiveFailure({ kind: "protocol", method: methodName(method) });
    }
  }

  private read(method: string, params: Record<string, unknown>): LiveEvent | undefined {
    switch (method) {
      case "account/rateLimits/updated": {
        const limits = params.rateLimits;
        if (!Schema.is(bucket)(limits))
          throw new LiveFailure({ kind: "allowance", method, detail: "shape" });
        if (!limits.primary) throw new LiveFailure({ kind: "allowance", method, detail: "none" });
        break;
      }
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
        const request = text.trim().replace(/\s+/g, " ").toLowerCase();
        const repeat = this.asked.has(request);
        if (repeat) this.withheld += 1;
        this.pending.push(repeat ? undefined : { type: "handoff", id, text });
        this.asked.add(request);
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
        if (!this.pending.length || !this.turn?.blocked || this.turn.id !== record(params.turn).id)
          throw new Error();
        this.turn = undefined;
        return this.pending.shift();
      }
      case "thread/realtime/transcript/delta":
        if (params.role === "user" && typeof params.delta === "string" && params.delta.trim()) {
          this.asked.clear();
          this.sawUserDelta = true;
        }
        break;
      case "thread/realtime/transcript/done": {
        const { role, text } = params;
        if ((role === "user" || role === "assistant") && typeof text === "string" && text.trim()) {
          if (role === "user") {
            if (!this.sawUserDelta) this.asked.clear();
            this.sawUserDelta = false;
          }
          return { type: "transcript", role, text };
        }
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
        throw new LiveFailure({ kind: "realtime", method, detail: safeText(params.reason) });
      case "thread/realtime/error":
        throw new LiveFailure({ kind: "realtime", method, detail: safeText(params.message) });
      case "error": {
        const error = record(params.error);
        const detail = [errorCode(error.codexErrorInfo), safeText(error.message)];
        throw new LiveFailure({
          kind: "realtime",
          method,
          detail: detail.filter(Boolean).join(": "),
        });
      }
    }
  }
}
