import {
  type HomeSendInput,
  type MainNotifyInput,
  isHomeLaunchedThreadId,
} from "@t3tools/contracts/home";
import {
  type OrchestrationV2ThreadShell,
  type OrchestrationV2VoiceRelay,
} from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AgentCalls from "../../../agentCall/AgentCalls.ts";
import * as HomeService from "../../../home/HomeService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as VoiceSendHold from "../../../voice/VoiceSendHold.ts";
import { VoiceSessions } from "../../../voice/VoiceSessions.ts";
import { callerIsHome, readHomeChangeCaller } from "../../homeRouting.ts";
import { assertSameLink } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import { loadCaller, readCaller, unavailable } from "../../threadAccess.ts";
import { HomeToolkit } from "./tools.ts";

const DELIVERY = {
  started: "started",
  steered: "folded",
  queued: "queued",
  // Only a restart send restarts, and Home's sends are auto.
  restarted: "started",
} as const;

const HOME_ELSEWHERE =
  "Home isn't on this machine. Home follows this thread from the machine that launched it and reads your final reply, so put the blocker in your reply and end your turn.";

/** While the phone's gate decides whether Amar spoke over the agent, its send waits. */
const waitOutVoiceHold = Effect.fn("t3_home_send.waitOutVoiceHold")(function* (
  hold: VoiceSendHold.VoiceSendHold["Service"],
  { id, activeRunId }: OrchestrationV2ThreadShell,
) {
  if (!(yield* hold.wait(id))) return;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const now = yield* threads.getThreadShell(id).pipe(Effect.mapError(unavailable));
  const { turnItems: stops } = yield* threads
    .getThreadRecords(id, ["turnItems"], {
      turnItemTypes: ["run_interrupt_request"],
      turnItemRunIds: [activeRunId],
    })
    .pipe(Effect.mapError(unavailable));
  if (activeRunId !== null && now?.activeRunId === activeRunId && stops.length === 0) return;
  return yield* new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "Not sent: Amar spoke over this send, and this run was stopped.",
  });
});

const deliver = Effect.fn("t3_home_send.deliver")(function* (
  hold: VoiceSendHold.VoiceSendHold["Service"],
  threadId: ThreadId,
  input: HomeSendInput,
  voiceRelay?: OrchestrationV2VoiceRelay,
) {
  const caller = yield* loadCaller();
  if (caller.caller !== undefined) yield* waitOutVoiceHold(hold, caller.caller);
  const target = yield* caller.threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
  if (target !== null) yield* assertSameLink(caller, target);
  const sent = yield* (yield* OrchestratorMcpService.OrchestratorMcpService).sendToThread(
    caller.scope,
    {
      threadId,
      message: input.message,
      mode: "auto",
      ...(input.clientRequestId === undefined ? {} : { clientRequestId: input.clientRequestId }),
      ...(voiceRelay === undefined ? {} : { voiceRelay }),
    },
  );
  return {
    environmentId: caller.scope.environmentId,
    threadId,
    link: sent.link ?? McpInvocationContext.threadLinkFor(caller.scope, threadId, target?.title),
    messageId: sent.messageId,
    runId: sent.runId,
    delivery: DELIVERY[sent.delivery],
  };
});

const sendToHome =
  (hold: VoiceSendHold.VoiceSendHold["Service"], voiceRelay?: OrchestrationV2VoiceRelay) =>
  (input: HomeSendInput) =>
    Effect.gen(function* () {
      const callerThreadId = (yield* McpInvocationContext.McpInvocationContext).thread?.threadId;
      if (yield* callerIsHome())
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            callerThreadId !== undefined &&
            (yield* (yield* HomeService.HomeService).isOrchestrator(callerThreadId))
              ? "The Orchestrator reaches Main with t3_main_notify."
              : "Home cannot message itself.",
        });
      const home = yield* HomeService.HomeService;
      if (callerThreadId !== undefined && isHomeLaunchedThreadId(callerThreadId)) {
        const orchestrator = yield* home.liveOrchestratorThreadId.pipe(Effect.option);
        if (Option.isSome(orchestrator))
          return yield* deliver(hold, orchestrator.value, input, voiceRelay);
      }
      const threadId = yield* home.liveThreadId.pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: "thread_not_found",
              message:
                callerThreadId !== undefined && isHomeLaunchedThreadId(callerThreadId)
                  ? HOME_ELSEWHERE
                  : error.message,
            }),
        ),
      );
      return yield* deliver(hold, threadId, input, voiceRelay);
    });

const orchestratorUnavailable = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "thread_not_found", message: error.message });

const notifyMain = Effect.fn("t3_main_notify")(function* (input: MainNotifyInput) {
  const callerThreadId = (yield* McpInvocationContext.McpInvocationContext).thread?.threadId;
  const home = yield* HomeService.HomeService;
  if (callerThreadId === undefined || !(yield* home.isOrchestrator(callerThreadId)))
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Only the Orchestrator notifies Main.",
    });
  // A notice without `why` is T3 Code's own, so the Orchestrator's always carries one.
  const delivered = yield* home
    .notifyMain({ ...input, why: input.why ?? "" })
    .pipe(Effect.mapError(orchestratorUnavailable));
  return { delivered };
});

const orchestrationFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

const handlers = (
  hold: VoiceSendHold.VoiceSendHold["Service"],
): McpToolAccess.Handlers<typeof HomeToolkit.tools> => ({
  t3_home_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { scope } = yield* readCaller();
      const home = yield* HomeService.HomeService;
      return yield* home
        .read({
          ...input,
          link: (ref, title) =>
            McpInvocationContext.threadLinkFor(
              { ...scope, environmentId: ref.environmentId },
              ref.threadId,
              title,
            ),
        })
        .pipe(Effect.mapError(orchestrationFailure));
    }),
  ),
  t3_home_thread_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      yield* readCaller();
      const home = yield* HomeService.HomeService;
      return yield* home.readThread(input).pipe(Effect.mapError(orchestrationFailure));
    }),
  ),
  t3_home_search: McpToolAccess.readsHistory((input) =>
    Effect.gen(function* () {
      yield* readCaller();
      const home = yield* HomeService.HomeService;
      return yield* home.search(input).pipe(Effect.mapError(orchestrationFailure));
    }),
  ),
  // Home's thread is known only here, so its target checks run here too.
  t3_home_send: McpToolAccess.writesThreads(() => [], sendToHome(hold)),
  t3_voice_relay: McpToolAccess.writesThreads(
    () => [],
    (input) =>
      Effect.gen(function* () {
        const voiceThreadId = (yield* McpInvocationContext.McpInvocationContext).thread?.threadId;
        const peer =
          voiceThreadId === undefined ? undefined : (yield* VoiceSessions).peerOf(voiceThreadId);
        if (voiceThreadId === undefined || peer === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "Not sent: this thread is not on a voice call.",
          });
        if (peer === "home") return yield* sendToHome(hold, {})(input);
        const callId = yield* (yield* AgentCalls.AgentCalls).placedCallOn({
          voiceThreadId,
          callerThreadId: peer,
        });
        return yield* deliver(hold, peer, input, callId === undefined ? {} : { callId });
      }),
  ),
  t3_main_notify: McpToolAccess.writesThreads(() => [], notifyMain),
  t3_orchestrator_send: McpToolAccess.writesThreads(
    () => [],
    (input) =>
      Effect.gen(function* () {
        const home = yield* HomeService.HomeService;
        const callerThreadId = (yield* McpInvocationContext.McpInvocationContext).thread?.threadId;
        const main = yield* home.liveThreadId.pipe(Effect.option);
        if (Option.isNone(main) || callerThreadId !== main.value)
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "Only Home messages its Orchestrator.",
          });
        const threadId = yield* home.liveOrchestratorThreadId.pipe(
          Effect.mapError(orchestratorUnavailable),
        );
        const { wantsBack, ...send } = input;
        const wanted = wantsBack?.trim();
        return yield* deliver(
          hold,
          threadId,
          wanted ? { ...send, message: `${send.message}\n\nWants back: ${wanted}` } : send,
        );
      }),
  ),
  t3_thread_watch: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      if (!(yield* callerIsHome()))
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only Home can watch threads.",
        });
      const { scope } = yield* readHomeChangeCaller();
      const homeThreadId = scope.thread?.threadId;
      if (homeThreadId === undefined)
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only Home can watch threads.",
        });
      const home = yield* HomeService.HomeService;
      const environmentId = scope.environmentId;
      const { threadId } = input;
      if ((input.action === "watch" || input.action === "unwatch") && threadId === undefined)
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `${input.action} needs threadId.`,
        });
      const next = yield* home
        .updateWatches(homeThreadId, (current) => {
          switch (input.action) {
            case "watch_all":
              return { ...current, watchAll: true };
            case "unwatch_all":
              return { ...current, watchAll: false };
            case "watch":
              return HomeService.addWatch(current, { environmentId, threadId: threadId! });
            case "unwatch":
              return HomeService.removeWatch(current, { environmentId, threadId: threadId! });
          }
        })
        .pipe(Effect.mapError(unavailable));
      return { watchAll: next.watchAll, watches: next.watches };
    }),
  ),
});

export const HomeHandlersLive = McpToolAccess.toLayer(
  HomeToolkit,
  Effect.map(VoiceSendHold.VoiceSendHold, handlers),
);
