import type { LiveVoiceEvent } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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
    "backpressure",
  ]),
  method: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
}) {}
export const isLiveFailure = Schema.is(LiveFailure);

export const methodName = (value: unknown) =>
  typeof value === "string" &&
  [
    "account/read",
    "account/rateLimits/read",
    "account/rateLimits/updated",
    "account/updated",
    "thread/realtime/started",
    "thread/realtime/sdp",
    "thread/realtime/itemAdded",
    "thread/realtime/closed",
    "thread/realtime/error",
    "thread/tokenUsage/updated",
    "hook/started",
    "hook/completed",
    "turn/started",
    "turn/completed",
    "item/started",
    "item/completed",
    "error",
  ].includes(value)
    ? value
    : "unknown";

const shareableErrorPhrases = [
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
  if (value === "stopped") return value;
  const lower = value.toLowerCase();
  const phrase = shareableErrorPhrases.find((known) => lower.includes(known));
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
        detail: "voice none",
      });
  }
}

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

  get failure() {
    return this.first?.failure;
  }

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
  | Exclude<LiveVoiceEvent, { type: "ended" | "heartbeat" }>
  | { type: "handoff"; id: string; text: string };
export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
  return value as Record<string, unknown>;
}

const contextHeading = "Said just before in the call:";

const requestKey = (text: string) =>
  text
    .split(contextHeading, 1)[0]!
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replace(/[.!?。！？]+$/u, "");

const spokenLine = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
});
const spokenLines = Schema.decodeUnknownOption(Schema.Array(spokenLine));
export type SpokenLine = typeof spokenLine.Type;

/** GPT-Live answers some speech itself, so "Yes" can refer to words Main never got. */
function withContext(text: string, before: readonly SpokenLine[]) {
  if (!before.length) return text;
  const lines = before
    .slice(-8)
    .map(
      (line) => `> ${line.role === "user" ? "Me" : "GPT-Live"}: ${line.text.trim().slice(0, 600)}`,
    );
  return `${text.trim()}\n\n${contextHeading}\n${lines.join("\n")}`;
}

export class RealtimeSession {
  private phase: "setup" | "starting" | "started" | "connected" = "setup";
  private readonly seen = new Set<string>();
  private readonly pending: Array<LiveEvent | undefined> = [];
  private readonly asked = new Set<string>();
  private heard = "";
  private late: string | undefined;
  private withheld = 0;
  private completed = 0;
  private turn: { id: string; blocked: boolean } | undefined;

  /** GPT-Live can hand over a line of its history as if it were just said. */
  start(history: readonly SpokenLine[] = []) {
    for (const { role, text } of history) if (role === "user") this.asked.add(requestKey(text));
    this.phase = "starting";
  }

  get stage() {
    const turn = this.turn ? ", handoff turn" : "";
    const pending = this.pending.length ? `, ${this.pending.length} handoff waiting` : "";
    const withheld = this.withheld ? `, repeats withheld: ${this.withheld}` : "";
    return this.phase + turn + pending + withheld;
  }

  get progress() {
    return this.completed;
  }

  get waiting() {
    return (
      this.phase === "starting" ||
      this.phase === "started" ||
      this.turn !== undefined ||
      this.pending.length > 0
    );
  }

  /** GPT-Live re-sends unanswered requests. Only a request the user just said is new. */
  private takeSpeech(request: string) {
    if (!` ${requestKey(this.heard)}`.endsWith(` ${request}`)) return false;
    this.heard = "";
    return true;
  }

  private unsentBefore(transcript: unknown) {
    const lines = Option.getOrElse(spokenLines(transcript), () => []);
    const request = lines.findLastIndex(({ role }) => role === "user");
    const before = lines.slice(0, Math.max(0, request));
    const sent = before.findLastIndex(
      ({ role, text }) => role === "user" && this.asked.has(requestKey(text)),
    );
    const unsent = before.slice(sent + 1);
    const first = unsent.findIndex(({ role, text }) => role === "user" || /\?\s*$/.test(text));
    return first < 0 ? [] : unsent.slice(first);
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
        if (id.length > 256 || this.pending.length >= 16 || this.seen.size >= 4096)
          throw new LiveFailure({ kind: "guard", method });
        this.seen.add(id);
        const request = requestKey(text);
        if (!request) throw new Error();
        const spoken = this.takeSpeech(request);
        if (this.asked.has(request) && !spoken) {
          this.withheld++;
          this.pending.push(undefined);
          break;
        }
        const before = this.unsentBefore(item.active_transcript);
        this.pending.push({ type: "handoff", id, text: withContext(text, before) });
        this.asked.add(request);
        if (!spoken && !this.heard.trim()) this.late = request;
        break;
      }
      case "thread/realtime/transcript/delta":
        if (params.role !== "user" || typeof params.delta !== "string") break;
        this.heard = (this.heard + params.delta).slice(-8000);
        if (this.late && this.takeSpeech(this.late)) this.late = undefined;
        break;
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
        this.completed++;
        return this.pending.shift();
      }
      case "thread/realtime/transcript/done": {
        const { role, text } = params;
        if ((role === "user" || role === "assistant") && typeof text === "string" && text.trim()) {
          if (text.length > 32_768) throw new Error();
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
        throw new LiveFailure({
          kind: "realtime",
          method,
          detail: safeText(error.message),
        });
      }
    }
  }
}
