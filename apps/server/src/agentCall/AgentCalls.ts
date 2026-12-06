/**
 * Agent calls: an agent rings the user's phone, the first device to answer takes the call, and
 * the outcome goes back to the calling thread. The calls live in a JSON file in the state
 * directory, because a fork-only SQLite migration would collide with upstream's numbering.
 */
import {
  AgentCall,
  type AgentCallAnswerInput,
  type AgentCallAnswerResult,
  AgentCallId,
  AgentCallPush,
  type AgentCallReportInput,
  type AgentCallEndReason,
  type AgentCallStatus,
  type CallUserInput,
  type CallUserResult,
  callerNameFor,
  CommandId,
  type EnvironmentId,
  MessageId,
  type ThreadId,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { VOICE_SESSION_GRACE_MS, VoiceThreads } from "../orchestration-v2/VoiceThreads.ts";
import * as DirectApnsClient from "../relay/DirectApnsClient.ts";
import * as DirectApnsDevices from "../relay/DirectApnsDevices.ts";
import {
  type DirectPushDevice,
  missedCallAlertRequest,
} from "../relay/directAgentActivityPolicy.ts";
import {
  type AgentCallEvent,
  CONNECTING_TIMEOUT_MS,
  isAnsweredBy,
  RING_BACKSTOP_GRACE_MS,
  RING_WINDOW_MS,
  transition,
} from "./agentCallMachine.ts";

const CALLS_FILE = "agent-calls.json";
/** Ended calls stay this long, so a late report or a retried request still finds its call. */
const ENDED_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

const BUSY_MESSAGE =
  "The user is already on a call or in a voice session. Nothing rang. Write in this thread instead, or call again later.";

const NO_DIRECT_APNS_MESSAGE =
  "Agent calls need this server to push to iOS with its own APNs key, and it has none. The managed relay does not carry calls. Nothing rang.";
const NO_CALLABLE_DEVICE_MESSAGE =
  'No phone lets agents call it: the user turns on "Let agents call me" in the iOS app\'s Voice settings. Nothing rang.';
const UNDELIVERABLE_MESSAGE = "Apple's push service did not take the call, so nothing rang.";

const AGENT_CALL_MESSAGE_ID_PREFIX = "agent-call:";

const NOTIFICATION_OUTCOMES = {
  completed: "completed",
  declined: "updated",
  missed: "updated",
  filtered: "updated",
  busy: "updated",
  cancelled: "cancelled",
  failed: "failed",
} as const satisfies Record<AgentCallEndReason, string>;

const OUTCOME_SUMMARIES: Record<AgentCallEndReason, string> = {
  completed: "Call ended",
  declined: "Declined the call",
  missed: "Missed the call",
  filtered: "Focus silenced the call",
  busy: "Phone was busy",
  cancelled: "Call cancelled",
  failed: "Call failed",
};

const OUTCOME_LINES: Record<AgentCallEndReason, string> = {
  completed: "The user answered your call and you talked by voice.",
  declined: "The user declined your call.",
  missed: "The user didn't answer your call.",
  filtered: "Focus silenced your call on the user's phone, so it didn't ring.",
  busy: "The user's phone was busy, so your call didn't ring through.",
  cancelled: "Your call was cancelled before the user answered.",
  failed: "Your call failed: the user's phone answered but could not connect to it.",
};
const UNREACHED_LINE = "Your call failed: it never reached the user's phone, so nothing rang.";
const ALERTED_LINE = " Their phone shows that you tried to call.";

const isMissed = (reason: AgentCallEndReason) => reason === "missed" || reason === "filtered";

function outcomeText(call: StoredCall, environmentId: EnvironmentId): string {
  const reason = call.endReason ?? "failed";
  const voiceThread =
    reason === "completed" && call.voiceThreadId !== undefined
      ? ` The conversation is in ${formatThreadLink({ environmentId, threadId: call.voiceThreadId }, "the voice thread")}.`
      : "";
  const line =
    reason === "failed" && call.answeredAt === undefined ? UNREACHED_LINE : OUTCOME_LINES[reason];
  const alerted = call.missedCallAlerted === true ? ALERTED_LINE : "";
  return `Call outcome: ${line}${alerted}${voiceThread} You called because: ${JSON.stringify(call.reason)}`;
}

interface CallableDevice {
  readonly device: DirectPushDevice;
  readonly voipToken: string;
}

const encodePush = Schema.encodeSync(AgentCallPush);
const StoredCall = Schema.Struct({
  ...AgentCall.fields,
  outcomeDelivered: Schema.optional(Schema.Boolean),
  /** Whether a missed-call alert reached a phone, saved so a retry neither resends nor guesses. */
  missedCallAlerted: Schema.optional(Schema.Boolean),
});
type StoredCall = typeof StoredCall.Type;
const CallsJson = Schema.fromJsonString(Schema.Array(StoredCall));
const decodeCalls = Schema.decodeUnknownEffect(CallsJson);
const encodeCalls = Schema.encodeEffect(CallsJson);

export class AgentCallStoreError extends Schema.TaggedError<AgentCallStoreError>()(
  "AgentCallStoreError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Agent calls could not be saved.";
  }
}

const statusOf = (call: AgentCall): AgentCallStatus => ({
  state: call.state,
  ...(call.endReason === undefined ? {} : { endReason: call.endReason }),
});

export class AgentCalls extends Context.Service<
  AgentCalls,
  {
    /** Rings the phone for the calling thread, or says why nothing rang. */
    readonly place: (
      input: CallUserInput & { readonly callerThreadId: ThreadId },
    ) => Effect.Effect<CallUserResult, AgentCallStoreError>;
    /** The first device to answer takes the call; a repeat from it gets the same answer. */
    readonly answer: (
      input: AgentCallAnswerInput,
    ) => Effect.Effect<AgentCallAnswerResult, AgentCallStoreError>;
    readonly report: (input: AgentCallReportInput) => Effect.Effect<void, AgentCallStoreError>;
    /** The call's state now and on every change, ending with `ended`. */
    readonly watch: (callId: AgentCallId) => Stream.Stream<AgentCallStatus>;
    /** The call `callerThreadId` placed whose voice session runs on `voiceThreadId`. */
    readonly placedCallOn: (input: {
      readonly voiceThreadId: ThreadId;
      readonly callerThreadId: ThreadId;
    }) => Effect.Effect<AgentCallId | undefined>;
    /** Held while a voice session is open on this server; calls are busy meanwhile. */
    readonly voiceSession: Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/agentCall/AgentCalls") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const apns = yield* DirectApnsClient.DirectApnsClient;
  const devices = yield* DirectApnsDevices.DirectApnsDevices;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  const voiceThreads = yield* VoiceThreads;
  const layerScope = yield* Effect.scope;
  const filePath = path.join(config.stateDir, CALLS_FILE);
  // Every change reads and writes `calls` under this lock, so the first answer wins.
  const lock = yield* Semaphore.make(1);
  const changes = yield* PubSub.unbounded<StoredCall>();
  const voiceSessions = yield* Ref.make(0);

  const loaded = yield* fileSystem.readFileString(filePath).pipe(
    Effect.flatMap(decodeCalls),
    Effect.catchTags({
      PlatformError: (error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed<ReadonlyArray<StoredCall>>([])
          : Effect.fail(error),
    }),
    Effect.catch((cause) =>
      Effect.logWarning("agent calls could not be read; starting with none", { cause }).pipe(
        Effect.as<ReadonlyArray<StoredCall>>([]),
      ),
    ),
  );
  const calls = new Map(loaded.map((call) => [call.id, call]));
  const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
  const now = Clock.currentTimeMillis.pipe(Effect.map(isoAt));

  const persist = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    for (const call of calls.values()) {
      if (call.endedAt !== undefined && nowMs - Date.parse(call.endedAt) > ENDED_RETENTION_MS) {
        calls.delete(call.id);
      }
    }
    const contents = yield* encodeCalls([...calls.values()]).pipe(Effect.orDie);
    yield* writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.mapError((cause) => new AgentCallStoreError({ cause })),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
  });

  const save = Effect.fnUntraced(function* (call: StoredCall) {
    const previous = calls.get(call.id);
    calls.set(call.id, call);
    yield* persist.pipe(
      Effect.tapError(() =>
        Effect.sync(() =>
          previous === undefined ? calls.delete(call.id) : calls.set(call.id, previous),
        ),
      ),
    );
    yield* PubSub.publish(changes, call);
  });

  const after = (delayMs: number, effect: Effect.Effect<unknown, AgentCallStoreError>) =>
    Effect.sleep(Math.max(0, delayMs)).pipe(
      Effect.andThen(effect),
      Effect.catch((cause) => Effect.logWarning("an agent call timer failed", { cause })),
      Effect.forkIn(layerScope),
      Effect.asVoid,
    );

  const msUntil = (iso: string, plusMs: number) =>
    Clock.currentTimeMillis.pipe(Effect.map((nowMs) => Date.parse(iso) + plusMs - nowMs));

  // Connected calls end when no voice session is open: the phone may have died without a report.
  const endAbandonedCalls: Effect.Effect<void, AgentCallStoreError> = Effect.gen(function* () {
    if ((yield* Ref.get(voiceSessions)) > 0) return;
    for (const call of calls.values()) {
      if (call.state !== "connected") continue;
      yield* apply(call.id, { type: "abandoned", at: yield* now });
    }
  });

  const armTimers = Effect.fnUntraced(function* (call: StoredCall) {
    switch (call.state) {
      case "ringing":
        return yield* after(
          yield* msUntil(call.expiresAt, RING_BACKSTOP_GRACE_MS),
          now.pipe(Effect.flatMap((at) => apply(call.id, { type: "ringTimeout", at }))),
        );
      case "connecting":
        return yield* after(
          yield* msUntil(call.answeredAt ?? call.createdAt, CONNECTING_TIMEOUT_MS),
          now.pipe(Effect.flatMap((at) => apply(call.id, { type: "connectTimeout", at }))),
        );
      case "connected":
        return yield* after(VOICE_SESSION_GRACE_MS, endAbandonedCalls);
      case "ended":
        return call.outcomeDelivered === true
          ? undefined
          : yield* after(0, deliverOutcome(call.id));
    }
  });

  const apply = (
    callId: AgentCallId,
    event: AgentCallEvent,
  ): Effect.Effect<StoredCall | undefined, AgentCallStoreError> =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const call = calls.get(callId);
        if (call === undefined) return undefined;
        const next = transition(call, event);
        if (next === call) return call;
        yield* save(next);
        if (next.state !== call.state) yield* armTimers(next);
        return next;
      }),
    );

  const update = (
    callId: AgentCallId,
    fields: Pick<StoredCall, "outcomeDelivered" | "missedCallAlerted">,
  ) =>
    lock.withPermits(1)(
      Effect.suspend(() => {
        const current = calls.get(callId);
        return current === undefined ? Effect.void : save({ ...current, ...fields });
      }),
    );

  const postOutcomeToCaller = Effect.fnUntraced(function* (
    call: StoredCall,
    endReason: AgentCallEndReason,
  ) {
    const shell = yield* threads.getThreadShell(call.callerThreadId);
    if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) return;
    const id = `${AGENT_CALL_MESSAGE_ID_PREFIX}${call.id}`;
    const text = outcomeText(call, environmentId);
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(id),
      threadId: call.callerThreadId,
      messageId: MessageId.make(id),
      text,
      notification: {
        source: { kind: "system" },
        outcome: NOTIFICATION_OUTCOMES[endReason],
        summary: OUTCOME_SUMMARIES[endReason],
        detail: text,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
  });

  const deliverOutcome = Effect.fn("AgentCalls.deliverOutcome")(
    function* (callId: AgentCallId) {
      const call = calls.get(callId);
      if (call?.endReason === undefined || call.outcomeDelivered === true) return;
      const alerted =
        isMissed(call.endReason) && call.missedCallAlerted === undefined
          ? { missedCallAlerted: yield* alertMissedCall(call) }
          : undefined;
      // Saved before posting, so a restart retries only the post, never the alert.
      if (alerted !== undefined) yield* update(callId, alerted);
      yield* postOutcomeToCaller({ ...call, ...alerted }, call.endReason);
      yield* update(callId, { outcomeDelivered: true });
    },
    (effect, callId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("an agent call's outcome could not be delivered; retrying on restart", {
            callId,
            cause,
          }),
        ),
      ),
  );

  const alertMissedCall = Effect.fnUntraced(function* (call: StoredCall) {
    const listed = yield* devices.list.pipe(Effect.orElseSucceed(() => []));
    const results = yield* Effect.forEach(
      listed.filter((device) => device.voipToken !== undefined && device.notificationsEnabled),
      (device) =>
        apns.send({
          device,
          request: missedCallAlertRequest(device.apnsToken, {
            callerName: call.callerName,
            reason: call.reason,
            environmentId,
            threadId: call.callerThreadId,
          }),
        }),
      { concurrency: "unbounded" },
    );
    return results.some((result) => result.outcome === "sent");
  });

  const callableDevices = devices.list.pipe(
    Effect.map((listed) =>
      listed.flatMap((device): Array<CallableDevice> =>
        device.voipToken === undefined ? [] : [{ device, voipToken: device.voipToken }],
      ),
    ),
    Effect.catch((cause) =>
      Effect.logWarning("push devices could not be read for a call", { cause }).pipe(Effect.as([])),
    ),
  );

  const ring = Effect.fnUntraced(function* (
    call: AgentCall,
    callable: ReadonlyArray<CallableDevice>,
  ) {
    const payload = encodePush({
      callId: call.id,
      callerName: call.callerName,
      callerThreadId: call.callerThreadId,
      environmentId,
      expiresAt: call.expiresAt,
    });
    const unreached = yield* Effect.forEach(
      callable,
      ({ device, voipToken }) =>
        apns
          .send({
            device,
            request: {
              pushType: "voip",
              token: voipToken,
              priority: "10",
              payload,
              apnsId: call.id,
            },
          })
          .pipe(
            Effect.tap((result) =>
              result.outcome === "rejected" && result.removeToken
                ? devices
                    .rejectVoipToken({ deviceId: device.deviceId, voipToken })
                    .pipe(Effect.ignore({ log: true }))
                : Effect.void,
            ),
            Effect.map((result) => (result.outcome === "sent" ? [] : [device.deviceId])),
          ),
      { concurrency: "unbounded" },
    );
    return unreached.flat();
  });

  const isBusy = Effect.gen(function* () {
    if ((yield* Ref.get(voiceSessions)) > 0) return true;
    return [...calls.values()].some((call) => call.state !== "ended");
  });

  for (const call of calls.values()) {
    // Until its phone reopens the gate, a restart keeps a connected call's session for the grace.
    if (call.state === "connected" && call.voiceThreadId !== undefined) {
      yield* Effect.scoped(voiceThreads.session(call.voiceThreadId, call.callerThreadId)).pipe(
        Effect.ignore,
      );
    }
    yield* armTimers(call);
  }

  return AgentCalls.of({
    place: Effect.fn("AgentCalls.place")(function* (input) {
      const placed = yield* lock.withPermits(1)(
        Effect.gen(function* (): Effect.fn.Return<
          | CallUserResult
          | {
              readonly status: "placed";
              readonly call: AgentCall;
              readonly callable: ReadonlyArray<CallableDevice>;
            },
          AgentCallStoreError
        > {
          const earlier =
            input.clientRequestId === undefined
              ? undefined
              : [...calls.values()].find(
                  (call) =>
                    call.callerThreadId === input.callerThreadId &&
                    call.clientRequestId === input.clientRequestId,
                );
          if (earlier !== undefined) return { status: "ringing", callId: earlier.id };
          if (!(yield* apns.isConfigured)) {
            return { status: "not_allowed", message: NO_DIRECT_APNS_MESSAGE };
          }
          const callable = yield* callableDevices;
          if (callable.length === 0) {
            return { status: "not_allowed", message: NO_CALLABLE_DEVICE_MESSAGE };
          }
          if (yield* isBusy) return { status: "busy", message: BUSY_MESSAGE };
          const shell = yield* threads
            .getThreadShell(input.callerThreadId)
            .pipe(Effect.orElseSucceed(() => null));
          const nowMs = yield* Clock.currentTimeMillis;
          const call: AgentCall = {
            id: AgentCallId.make(yield* random.uuidV4().pipe(Effect.orDie)),
            callerThreadId: input.callerThreadId,
            callerName: callerNameFor(input.callerThreadId, shell?.title),
            reason: input.reason,
            opener: input.opener,
            createdAt: isoAt(nowMs),
            expiresAt: isoAt(nowMs + RING_WINDOW_MS),
            state: "ringing",
            rings: callable.map(({ device }) => ({ deviceId: device.deviceId })),
            ...(input.clientRequestId === undefined
              ? {}
              : { clientRequestId: input.clientRequestId }),
          };
          yield* save(call);
          yield* armTimers(call);
          return { status: "placed", call, callable };
        }),
      );
      if (placed.status !== "placed") return placed;
      const unreached = yield* ring(placed.call, placed.callable);
      if (unreached.length > 0) {
        yield* apply(placed.call.id, { type: "unreached", deviceIds: unreached, at: yield* now });
      }
      return unreached.length < placed.callable.length
        ? { status: "ringing", callId: placed.call.id }
        : { status: "failed", message: UNDELIVERABLE_MESSAGE };
    }),
    answer: Effect.fn("AgentCalls.answer")(function* (input) {
      const call = yield* apply(input.callId, {
        type: "answer",
        deviceId: input.deviceId,
        at: yield* now,
      });
      if (call === undefined) return { kind: "gone", state: "ended" } as const;
      if (!isAnsweredBy(call, input.deviceId)) {
        return {
          kind: "gone",
          state: call.state,
          ...(call.endReason === undefined ? {} : { endReason: call.endReason }),
        } as const;
      }
      return {
        kind: "ok",
        callerThreadId: call.callerThreadId,
        callerName: call.callerName,
        reason: call.reason,
        opener: call.opener,
      } as const;
    }),
    report: Effect.fn("AgentCalls.report")(function* (input) {
      const at = yield* now;
      yield* apply(
        input.callId,
        input.event === "connected"
          ? {
              type: "connected",
              deviceId: input.deviceId,
              at,
              voiceThreadId: input.voiceThreadId,
            }
          : { type: "end", reason: input.endReason, deviceId: input.deviceId, at },
      );
    }),
    watch: (callId) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          const current = calls.get(callId);
          if (current === undefined) {
            const gone: AgentCallStatus = { state: "ended" };
            return Stream.make(gone);
          }
          return Stream.concat(
            Stream.make(current),
            Stream.fromSubscription(subscription).pipe(Stream.filter((call) => call.id === callId)),
          ).pipe(
            // A change between subscribing and reading the call arrives twice.
            Stream.changes,
            Stream.map(statusOf),
            Stream.takeUntil((status) => status.state === "ended"),
          );
        }),
      ),
    placedCallOn: Effect.fn("AgentCalls.placedCallOn")(({ voiceThreadId, callerThreadId }) =>
      Effect.sync(
        () =>
          [...calls.values()].find(
            (call) =>
              call.voiceThreadId === voiceThreadId && call.callerThreadId === callerThreadId,
          )?.id,
      ),
    ),
    voiceSession: Effect.acquireRelease(
      Ref.update(voiceSessions, (count) => count + 1),
      () =>
        Ref.updateAndGet(voiceSessions, (count) => count - 1).pipe(
          Effect.flatMap((count) =>
            count === 0 ? after(VOICE_SESSION_GRACE_MS, endAbandonedCalls) : Effect.void,
          ),
        ),
    ).pipe(Effect.asVoid),
  });
});

export const layer = Layer.effect(AgentCalls, make);
