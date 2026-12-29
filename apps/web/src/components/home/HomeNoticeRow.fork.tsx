import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  homeAnswerAtom,
  homeAnswerControl,
  homeAnswerItemId,
  homeAskState,
  homePlainAnswerTarget,
  homeRequestResult,
  homeNoticeText,
  mainRequestAskAt,
  mainSentAt,
} from "@t3tools/client-runtime/state/home";
import type { HomeNoticeNotificationSource } from "@t3tools/contracts/homeNotice.fork";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ProviderApprovalDecision } from "@t3tools/contracts/providerPolicy";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowUpIcon, ChevronRightIcon } from "lucide-react";
import { useAtom, useAtomValue } from "@effect/atom-react";
import { homeQuestionsAtom, homeTurnItemAtom } from "~/state/home";
import { useHomeTexting } from "./homeTexting.fork";
import { HomeBubble, HomeTimeSlot } from "./HomeReply.fork";
import { use, type ChangeEvent } from "react";

import { openLinkedThreadRead } from "~/lib/sideChatPane";
import { cn, newMessageId } from "~/lib/utils";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentScope } from "~/state/session";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { useQuietThreadProjection, useQuietThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import ChatMarkdown from "../ChatMarkdown";
import { LinkRequestCard } from "../chat/LinkRequestCard";
import { SecretRequestCard } from "../chat/SecretRequestCard";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { Button } from "../ui/button";
import { useWorkflowThreadOpen } from "../workflows/useWorkflowThreadOpen";

type HomeNotice = Extract<OrchestrationV2TurnItem, { type: "notification" }> & {
  source: HomeNoticeNotificationSource;
};

export const isHomeNotice = (item: OrchestrationV2TurnItem | undefined): item is HomeNotice =>
  item?.type === "notification" && item.source.kind === "home";

export function HomeNoticeRow({ item, createdAt }: { item: HomeNotice; createdAt: string }) {
  const { source } = item;
  const text = homeNoticeText(source, item.summary);
  const { activeThreadEnvironmentId, threadRef } = use(TimelineRowCtx);
  const texting = useHomeTexting(activeThreadEnvironmentId, threadRef?.threadId);
  const target = { id: item.id, text, title: source.title, source };
  if (source.notice === "ask") {
    return <HomeAsk key={item.id} target={target} createdAt={createdAt} texting={texting} />;
  }
  const content = (
    <div className="py-1" data-home-time-text>
      {source.notice === "failure" ? <ThreadName source={source} /> : null}
      <ChatMarkdown
        text={text}
        cwd={undefined}
        mediaThreadRef={scopeThreadRef(source.environmentId, source.threadId)}
        parseRawHtml={false}
        lineBreaks
      />
    </div>
  );
  return texting ? <HomeBubble target={target}>{content}</HomeBubble> : content;
}

function ThreadName(props: { source: HomeNoticeNotificationSource; number?: number }) {
  const gt = useGT();
  const navigate = useNavigate();
  const {
    activeThreadEnvironmentId: viaEnvironmentId,
    threadRef,
    onOpenThread,
  } = use(TimelineRowCtx);
  const { environmentId, threadId, title } = props.source;
  const { open, label } = useWorkflowThreadOpen(viaEnvironmentId, environmentId);
  const openThread = () => {
    if (open === "direct") return onOpenThread(threadId, environmentId, "panel");
    if (open === "linked" && label !== null) {
      openLinkedThreadRead({
        panelRef: threadRef,
        target: { viaEnvironmentId, environmentId, threadId, label, title },
        intent: "panel",
        navigate,
      });
    }
  };
  return (
    <button
      type="button"
      disabled={open === "unavailable"}
      className="-ms-1 mb-0.5 inline-flex items-center gap-0.5 rounded-md px-1 text-muted-foreground text-xs enabled:hover:bg-accent enabled:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onClick={openThread}
    >
      <span className="truncate font-medium">
        {props.number ? `${props.number} · ` : null}
        {title}
      </span>
      {props.source.notice === "failure" ? (
        <span className="text-destructive-foreground">{gt`· failed`}</span>
      ) : null}
      {open !== "unavailable" ? <ChevronRightIcon className="size-3 shrink-0" aria-hidden /> : null}
    </button>
  );
}

function AnswerText({ text }: { text: string }) {
  return (
    <div className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
      {Array.from(text.matchAll(/^([ \t]*(?:[-*•]|\d+[.)])[ \t]+)?(.*\n?)/gm), (match) => {
        const [line, marker, body] = match;
        if (!marker) return line;
        return (
          <div key={match.index} className="flex">
            <span>{marker}</span>
            <span className="min-w-0 flex-1">{body}</span>
          </div>
        );
      })}
    </div>
  );
}

function HomeAsk(props: {
  target: { id: string; title: string; source: HomeNoticeNotificationSource; text: string };
  createdAt: string;
  texting: boolean;
}) {
  const { source, text } = props.target;
  const gt = useGT();
  const { canOperateThread, threadRef, routeThreadKey } = use(TimelineRowCtx);
  const canOperate = useEnvironmentScope(source.environmentId, AuthOrchestrationOperateScope);
  const questions = useAtomValue(homeQuestionsAtom(routeThreadKey));
  const number = questions.findIndex((q) => q.itemId === props.target.id) + 1;
  const shell = useQuietThreadShell(scopeThreadRef(source.environmentId, source.threadId));
  const main = useQuietThreadProjection(source.requestId === undefined ? threadRef : null);
  const answerAtom = homeAnswerAtom(JSON.stringify([routeThreadKey, props.target.id]));
  const [{ draft, sent, sending }, setAnswer] = useAtom(answerAtom);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn);
  const respondToApproval = useOrchestrationCommand(threadEnvironment.respondToApproval);
  const respondToUserInput = useOrchestrationCommand(threadEnvironment.respondToUserInput);
  const { requestId } = source;
  const pendingRequestId = shell?.source.pendingRuntimeRequest?.id ?? null;
  const plainTarget = props.texting ? homePlainAnswerTarget(routeThreadKey, props.target) : null;
  const detailId = homeAnswerItemId(source, plainTarget, shell, props.createdAt);
  const card = useEnvironmentQuery(
    detailId ? homeTurnItemAtom({ ...source, itemId: detailId }) : null,
  );
  const result = homeRequestResult(source, card.data?.item, plainTarget);
  const state = homeAskState({
    requestId,
    noticeAt: props.createdAt,
    shell:
      shell === null
        ? null
        : {
            pendingRequestId,
            settledOverride: shell.settledOverride,
            latestUserMessageAt: shell.latestUserMessageAt,
            latestUserAuthoredMessageAt: shell.latestUserAuthoredMessageAt,
          },
    mainSentAt: mainSentAt(main, source),
    requestAskAt: mainRequestAskAt(main, source),
    requestCardStatus: result?.status ?? null,
  });
  const answerText = result?.approvalDecision
    ? null
    : props.texting
      ? (result?.answer ?? sent)
      : sent;
  const closed = state === "answered" || state === "closed" || shell?.archivedAt != null || !!sent;
  const submitting = props.texting && sending;
  const showAnswer = props.texting && state !== "closed" && !submitting && !!answerText;
  const choiceAnswer =
    showAnswer &&
    source.questions?.length === 1 &&
    source.questions[0]?.options.some((option) => option.label === answerText);
  const status = (() => {
    if (submitting) return null;
    if (result?.approvalDecision === "approved") return gt`Approved`;
    if (result?.approvalDecision === "declined") return gt`Declined`;
    if (props.texting && requestId !== undefined && state === "closed") {
      return result?.status === "failed" ? gt`Failed` : gt`Cancelled`;
    }
    if (showAnswer) return gt`Answered`;
    if (answerText) return gt`Answered · ${{ answer: answerText }}`;
    if (state === "answered" && (!props.texting || requestId !== undefined)) return gt`Answered`;
    if (closed) return gt`Closed`;
    if (sending) return gt`Sending…`;
    if (props.texting && state === "unknown" && !card.isPending) return gt`Unavailable`;
    return null;
  })();
  const control =
    submitting ||
    (!sending && !closed && number > 0 && state === "open" && canOperate && canOperateThread)
      ? homeAnswerControl(source, card.data?.item)
      : null;
  const { environmentId, threadId } = source;
  const send = async (label: string, respond: () => Promise<{ _tag: string }>) => {
    const current = appAtomRegistry.get(answerAtom);
    if (
      current.sending ||
      current.sent !== null ||
      !appAtomRegistry
        .get(homeQuestionsAtom(routeThreadKey))
        .some((q) => q.itemId === props.target.id)
    )
      return;

    setAnswer({ draft, sent: null, sending: true });
    if ((await respond())._tag === "Failure") {
      setAnswer({ draft, sent: null });
    } else {
      setAnswer({ draft: "", sent: label });
    }
  };
  const approve = (decision: ProviderApprovalDecision) =>
    control?.kind === "approval" &&
    send(decision === "accept" ? gt`Approved` : gt`Declined`, () =>
      respondToApproval({
        environmentId,
        input: { threadId, requestId: control.requestId, decision },
      }),
    );
  const answer = (label: string, value: string) =>
    control?.kind === "question" &&
    send(label, () =>
      respondToUserInput({
        environmentId,
        input: { threadId, requestId: control.requestId, answers: { [control.questionId]: value } },
      }),
    );
  const choices =
    control?.kind === "approval"
      ? [
          { label: gt`Approve`, decision: "accept" as const },
          { label: gt`Decline`, decision: "decline" as const },
        ]
      : control?.kind === "question"
        ? control.options.map((option) => ({
            label: option.label,
            value: option.value ?? option.label,
          }))
        : [];
  const acceptsText =
    control?.kind === "message"
      ? submitting ||
        (shell && !pendingRequestId && !shell.hasPendingApprovals && !shell.hasPendingUserInput)
      : control?.kind === "question" && !control.options.length;
  const submitText = () => {
    const value = plainTarget ? draft : draft.trim();
    if (!value.trim() || !acceptsText || !shell) return;
    if (control?.kind === "question") {
      void answer(value, value);
      return;
    }
    void send(value, () =>
      startTurn({
        environmentId,
        input: {
          threadId,
          dispatchMode: "start",
          ...(plainTarget && { commandId: plainTarget.commandId }),
          message: {
            messageId: plainTarget?.messageId ?? newMessageId(),
            role: "user",
            text: value,
            attachments: [],
          },
          runtimeMode: shell.runtimeMode,
          interactionMode: shell.interactionMode,
        },
      }),
    );
  };
  const timeAt = !props.texting
    ? null
    : status
      ? "status"
      : choices.length > 0
        ? "choices"
        : control?.kind === "card"
          ? null
          : "prompt";
  const field = {
    value: draft,
    readOnly: sending,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setAnswer({ draft: event.target.value, sent: null }),
    placeholder: gt`Type your answer`,
    "aria-label": gt`Type your answer`,
    autoComplete: "off",
  };
  const content = (
    <div
      aria-busy={submitting}
      className={cn(props.texting && "wrap-anywhere", closed && "text-muted-foreground")}
    >
      <ThreadName source={source} number={number} />
      {control?.kind === "card" ? (
        <div className="mt-1.5">
          {control.item.type === "secret_request" ? (
            <SecretRequestCard
              environmentId={environmentId}
              item={control.item}
              visibility="local"
              pasteThread={threadRef ?? undefined}
            />
          ) : (
            <LinkRequestCard environmentId={environmentId} item={control.item} visibility="local" />
          )}
        </div>
      ) : (
        <p
          data-home-time-host={timeAt === "prompt" ? "" : undefined}
          className={cn(
            "whitespace-pre-wrap",
            props.texting ? "text-sm leading-relaxed" : "text-base leading-relaxed",
          )}
        >
          {text}
        </p>
      )}
      {status ? (
        <div
          role="status"
          className={cn(
            "mt-1",
            (choiceAnswer || timeAt === "status") && "flex flex-wrap items-baseline gap-x-2",
          )}
        >
          <span
            className={cn(
              "block whitespace-pre-wrap text-xs",
              result?.status === "failed" && "text-destructive-foreground",
            )}
          >
            {status}
          </span>
          {showAnswer && choiceAnswer ? <AnswerText text={answerText} /> : null}
          {timeAt === "status" ? <HomeTimeSlot className="ms-auto" /> : null}
          {showAnswer && !choiceAnswer ? (
            <div className="basis-full">
              <AnswerText text={answerText} />
            </div>
          ) : null}
        </div>
      ) : null}
      {choices.length > 0 ? (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {choices.map((choice) => (
            <Button
              key={choice.label}
              disabled={sending}
              variant="outline"
              size="sm-pill"
              onClick={() =>
                "decision" in choice ? approve(choice.decision) : answer(choice.label, choice.value)
              }
            >
              {choice.label}
            </Button>
          ))}
          {timeAt === "choices" ? <HomeTimeSlot className="ms-auto self-center" /> : null}
        </div>
      ) : null}
      {acceptsText ? (
        <form
          className={cn("mt-2 flex gap-1.5", props.texting ? "items-end" : "items-center")}
          onSubmit={(event) => {
            event.preventDefault();
            submitText();
          }}
        >
          {props.texting ? (
            <div className="min-w-0 flex-1 [&_textarea]:resize-none">
              <Textarea rows={1} {...field} />
            </div>
          ) : (
            <Input {...field} />
          )}
          <Button
            type="submit"
            size="icon-sm"
            aria-label={gt`Send`}
            disabled={sending || !draft.trim()}
          >
            <ArrowUpIcon aria-hidden />
          </Button>
        </form>
      ) : null}
    </div>
  );
  return props.texting ? (
    <HomeBubble
      target={props.target}
      // A quoted reply would invite the secret into Main's chat.
      canReply={control?.kind !== "card"}
      wide={control?.kind === "card" || !!acceptsText || (showAnswer && !choiceAnswer)}
    >
      {content}
    </HomeBubble>
  ) : (
    content
  );
}
