import {
  type HomeSendInput,
  isHomeLaunchedThreadId,
  type OrchestrationV2ThreadShell,
  OrchestratorMcpFailure,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as HomeService from "../../../home/HomeService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { VoiceThreads } from "../../../orchestration-v2/VoiceThreads.ts";
import * as VoiceSendHold from "../../../voice/VoiceSendHold.ts";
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

const waitOutVoiceHold = Effect.fn("t3_home_send.waitOutVoiceHold")(function* (
  hold: VoiceSendHold.VoiceSendHold["Service"],
  caller: OrchestrationV2ThreadShell,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  if (!(yield* hold.wait(caller.id))) return;
  const runId = caller.activeRunId;
  const now = yield* threads.getThreadShell(caller.id).pipe(Effect.mapError(unavailable));
  const { turnItems: stops } = yield* threads
    .getThreadRecords(caller.id, ["turnItems"], {
      turnItemTypes: ["run_interrupt_request"],
      turnItemRunIds: [runId],
    })
    .pipe(Effect.mapError(unavailable));
  if (runId !== null && now?.activeRunId === runId && stops.length === 0) return;
  return yield* new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "Not sent: Amar spoke over this send, and this run was stopped.",
  });
});

const deliver = Effect.fn("t3_home_send.deliver")(function* (
  hold: VoiceSendHold.VoiceSendHold["Service"],
  threadId: ThreadId,
  input: HomeSendInput,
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

const sendToHome = (hold: VoiceSendHold.VoiceSendHold["Service"]) => (input: HomeSendInput) =>
  Effect.gen(function* () {
    if (yield* callerIsHome())
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Home cannot message itself.",
      });
    const callerThreadId = (yield* McpInvocationContext.McpInvocationContext).thread?.threadId;
    const threadId = yield* (yield* HomeService.HomeService).liveThreadId.pipe(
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
    return yield* deliver(hold, threadId, input);
  });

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
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
    }),
  ),
  // Home's thread is known only here, so its target checks run here too.
  t3_home_send: McpToolAccess.writesThreads(() => [], sendToHome(hold)),
  t3_voice_relay: McpToolAccess.writesThreads(
    () => [],
    (input) =>
      Effect.gen(function* () {
        const callerThreadId = (yield* McpInvocationContext.McpInvocationContext).thread?.threadId;
        const peer =
          callerThreadId === undefined ? undefined : (yield* VoiceThreads).peerOf(callerThreadId);
        if (peer === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "Not sent: this thread is not on a voice call.",
          });
        return yield* peer.kind === "home"
          ? sendToHome(hold)(input)
          : deliver(hold, peer.threadId, input);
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
