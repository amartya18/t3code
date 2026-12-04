import type { EnvironmentId } from "@t3tools/contracts";

const DAY_MS = 24 * 60 * 60 * 1000;
const MIB = 1024 * 1024;

export const OUTBOX_MAX_AGE_MS = 30 * DAY_MS;
export const OUTBOX_MAX_BYTES = 512 * MIB;
/** Upload reads the FLAC into JS memory, so a bigger one could kill the app at every launch. */
export const AUDIO_MAX_BYTES = 64 * MIB;
export const RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000] as const;

export interface OutboxCall {
  readonly threadId: string;
  readonly sidecarUri: string | null;
  readonly sidecar: {
    readonly environmentId: EnvironmentId;
    readonly openedAtMs: number;
    readonly audioStartedAtMs: number | null;
  } | null;
  readonly log: OutboxFile | null;
  readonly audio: OutboxFile | null;
}

interface OutboxFile {
  readonly uri: string;
  readonly bytes: number;
}

export interface DrainContext {
  readonly nowMs: number;
  readonly diagnostics: boolean;
  readonly audio: boolean;
}

export type Upload =
  | { readonly kind: "log"; readonly uri: string }
  | { readonly kind: "audio"; readonly uri: string; readonly startedAtMs: number };

export interface PlannedCall {
  readonly threadId: string;
  readonly environmentId: EnvironmentId;
  readonly sidecarUri: string;
  readonly log: Upload | null;
  readonly audio: Upload | null;
}

export interface DrainPlan {
  readonly drop: ReadonlyArray<string>;
  readonly calls: ReadonlyArray<PlannedCall>;
}

const filesOf = (call: OutboxCall) =>
  [call.log?.uri, call.audio?.uri, call.sidecarUri ?? undefined].filter((uri) => uri !== undefined);

/** Decides what a drain uploads and what it deletes unsent. `calls` is oldest first. */
export function planDrain(calls: ReadonlyArray<OutboxCall>, context: DrainContext): DrainPlan {
  const drop: Array<string> = [];
  const kept: Array<PlannedCall> = [];
  let bytes = 0;
  let full = false;
  for (const call of [...calls].reverse()) {
    const { sidecar, sidecarUri } = call;
    if (
      !context.diagnostics ||
      sidecar === null ||
      sidecarUri === null ||
      context.nowMs - sidecar.openedAtMs > OUTBOX_MAX_AGE_MS
    ) {
      drop.push(...filesOf(call));
      continue;
    }
    let audio: Upload | null = null;
    if (call.audio !== null) {
      if (
        context.audio &&
        call.audio.bytes > 0 &&
        call.audio.bytes <= AUDIO_MAX_BYTES &&
        sidecar.audioStartedAtMs !== null
      ) {
        audio = { kind: "audio", uri: call.audio.uri, startedAtMs: sidecar.audioStartedAtMs };
      } else {
        drop.push(call.audio.uri);
      }
    }
    const callBytes = (call.log?.bytes ?? 0) + (audio === null ? 0 : (call.audio?.bytes ?? 0));
    full ||= bytes + callBytes > OUTBOX_MAX_BYTES;
    if (full) {
      drop.push(...filesOf(call));
      continue;
    }
    bytes += callBytes;
    kept.push({
      threadId: call.threadId,
      environmentId: sidecar.environmentId,
      sidecarUri,
      log: call.log === null ? null : { kind: "log", uri: call.log.uri },
      audio,
    });
  }
  return { drop, calls: kept.reverse() };
}

export type UploadVerdict = "sent" | "drop" | "retry";

// 404 and 405 come from a server older than these routes; the outbox bounds keep it waiting.
const KEPT_CLIENT_STATUSES = new Set([401, 403, 404, 405, 408, 429]);

/**
 * A failed upload is retried unless the server or a proxy refused this request for good, so one
 * bad file cannot hold up the calls behind it. Errors without a status, such as a proxy's HTML
 * error page, are retried.
 */
export function uploadFailureVerdict(error: {
  readonly _tag: string;
  readonly status?: number;
}): Exclude<UploadVerdict, "sent"> {
  switch (error._tag) {
    case "EnvironmentRequestInvalidError":
      return "drop";
    case "RemoteEnvironmentAuthUndeclaredStatusError":
      return refusedForGood(error.status ?? 0) ? "drop" : "retry";
    default:
      return "retry";
  }
}

const refusedForGood = (status: number) =>
  status >= 400 && status < 500 && !KEPT_CLIENT_STATUSES.has(status);

/** The verdict for a background upload, which reports only the response's status. */
export function uploadStatusVerdict(status: number): UploadVerdict {
  if (status >= 200 && status < 300) return "sent";
  return refusedForGood(status) ? "drop" : "retry";
}

export function retryDelayMs(attempt: number): number {
  return RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)] ?? 30 * 60_000;
}
