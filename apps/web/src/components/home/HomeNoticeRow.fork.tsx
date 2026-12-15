import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { homeAskState, homeNoticeText, mainSentAt } from "@t3tools/client-runtime/state/home";
import type {
  HomeNoticeNotificationSource,
  OrchestrationV2TurnItem,
  ProviderApprovalDecision,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { homeQuestionsAtom } from "~/state/home";
import { useHomeTexting } from "./homeTexting.fork";
import { HomeBubble } from "./HomeReply.fork";
import { use, useRef, useState } from "react";

import { openLinkedThreadRead } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { useQuietThreadProjection, useQuietThreadShell } from "~/state/entities";
import { useTurnItemDetail } from "~/state/queries";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import ChatMarkdown from "../ChatMarkdown";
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
    <div className="py-1">
      <ThreadName source={source} failed={source.notice === "failure"} />
      <ChatMarkdown text={text} cwd={undefined} parseRawHtml={false} lineBreaks />
    </div>
  );
  return texting ? <HomeBubble target={target}>{content}</HomeBubble> : content;
}

function ThreadName(props: {
  source: HomeNoticeNotificationSource;
  number?: number;
  failed?: boolean;
}) {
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
      {props.failed ? <span className="text-destructive-foreground">{gt`· failed`}</span> : null}
      {open !== "unavailable" ? <ChevronRightIcon className="size-3 shrink-0" aria-hidden /> : null}
    </button>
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
  const questions = useAtomValue(homeQuestionsAtom(routeThreadKey));
  const number = questions.findIndex((q) => q.itemId === props.target.id) + 1;
  const shell = useQuietThreadShell(scopeThreadRef(source.environmentId, source.threadId));
  const main = useQuietThreadProjection(source.requestId === undefined ? threadRef : null);
  const [sent, setSent] = useState<string | null>(null);
  const sending = useRef(false);
  const respondToApproval = useOrchestrationCommand(threadEnvironment.respondToApproval);
  const respondToUserInput = useOrchestrationCommand(threadEnvironment.respondToUserInput);
  const { requestId, requestItemId } = source;
  const pendingRequestId = shell?.source.pendingRuntimeRequest?.id ?? null;
  const card = useTurnItemDetail(
    sent || requestId === undefined || requestItemId === undefined || pendingRequestId === requestId
      ? null
      : {
          environmentId: source.environmentId,
          threadId: source.threadId,
          itemId: requestItemId,
          revision: shell?.updatedAt ?? "unloaded",
        },
  );
  const state = sent
    ? "answered"
    : homeAskState({
        requestId,
        noticeAt: props.createdAt,
        shell:
          shell === null
            ? null
            : {
                pendingRequestId,
                latestUserMessageAt: shell.latestUserMessageAt,
                latestUserAuthoredMessageAt: shell.latestUserAuthoredMessageAt,
              },
        mainSentAt: mainSentAt(main, source),
        requestCardStatus: card.data?.item?.status ?? null,
      });
  const closed = state === "answered" || state === "closed" || shell?.archivedAt != null;
  const question = source.questions?.length === 1 ? source.questions[0] : undefined;
  const target = { environmentId: source.environmentId, threadId: source.threadId };

  const send = async (label: string, respond: () => Promise<{ _tag: string }>) => {
    if (sending.current) return;
    sending.current = true;
    setSent(label);
    if ((await respond())._tag === "Failure") {
      sending.current = false;
      setSent(null);
    }
  };
  const approve = (decision: ProviderApprovalDecision) =>
    requestId &&
    send(decision === "accept" ? gt`Approved` : gt`Declined`, () =>
      respondToApproval({
        environmentId: target.environmentId,
        input: { threadId: target.threadId, requestId, decision },
      }),
    );
  const answer = (label: string, value: string) =>
    requestId &&
    question &&
    send(label, () =>
      respondToUserInput({
        environmentId: target.environmentId,
        input: {
          threadId: target.threadId,
          requestId,
          answers: { [question.id]: value },
        },
      }),
    );

  const choices =
    closed || state !== "open" || !canOperateThread || requestId === undefined
      ? []
      : source.approval
        ? [
            { label: gt`Approve`, decision: "accept" as const },
            { label: gt`Decline`, decision: "decline" as const },
          ]
        : (question?.options ?? []).map((option) => ({
            label: option.label,
            value: option.value ?? option.label,
          }));

  const content = (
    <div className={cn(closed && "text-muted-foreground")}>
      <ThreadName source={source} number={number} />
      <p className="whitespace-pre-wrap text-base leading-relaxed">{text}</p>
      {closed ? (
        <p role="status" className="mt-1 text-xs">
          {sent
            ? gt`Answered · ${{ answer: sent }}`
            : state === "answered"
              ? gt`Answered`
              : gt`Closed`}
        </p>
      ) : null}
      {choices.length > 0 ? (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {choices.map((choice) => (
            <Button
              key={choice.label}
              variant="outline"
              size="sm-pill"
              onClick={() =>
                "decision" in choice ? approve(choice.decision) : answer(choice.label, choice.value)
              }
            >
              {choice.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
  return props.texting ? (
    <HomeBubble target={props.target} canReply={!closed && number > 0} showReply={!choices.length}>
      {content}
    </HomeBubble>
  ) : (
    content
  );
}
