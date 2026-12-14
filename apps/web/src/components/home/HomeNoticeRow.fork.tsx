import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { homeAskState } from "@t3tools/client-runtime/state/home";
import type {
  HomeNoticeNotificationSource,
  OrchestrationV2TurnItem,
  ProviderApprovalDecision,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { use, useState } from "react";

import { useQuietThreadShell } from "~/state/entities";
import { useTurnItemDetail } from "~/state/queries";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { Button } from "../ui/button";

type HomeNotice = Extract<OrchestrationV2TurnItem, { type: "notification" }> & {
  source: HomeNoticeNotificationSource;
};

export const isHomeNotice = (item: OrchestrationV2TurnItem | undefined): item is HomeNotice =>
  item?.type === "notification" && item.source.kind === "home";

export function HomeNoticeRow({ item, createdAt }: { item: HomeNotice; createdAt: string }) {
  const { source } = item;
  const text = source.text ?? item.summary;
  if (source.notice !== "ask") {
    return (
      <div className="py-1">
        <ThreadName source={source} failed={source.notice === "failure"} />
        <ChatMarkdown text={text} cwd={undefined} parseRawHtml={false} lineBreaks />
      </div>
    );
  }
  return <HomeAsk source={source} text={text} createdAt={createdAt} />;
}

function ThreadName(props: { source: HomeNoticeNotificationSource; failed?: boolean }) {
  const gt = useGT();
  const { onOpenThread } = use(TimelineRowCtx);
  return (
    <button
      type="button"
      className="-ms-1 mb-0.5 inline-flex items-center gap-0.5 rounded-md px-1 text-muted-foreground text-xs hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onClick={() => onOpenThread(props.source.threadId, props.source.environmentId, "panel")}
    >
      <span className="truncate font-medium">{props.source.title}</span>
      {props.failed ? <span className="text-destructive-foreground">{gt`· failed`}</span> : null}
      <ChevronRightIcon className="size-3 shrink-0" aria-hidden />
    </button>
  );
}

function HomeAsk(props: { source: HomeNoticeNotificationSource; text: string; createdAt: string }) {
  const { source, text } = props;
  const gt = useGT();
  const { canOperateThread, threadRef } = use(TimelineRowCtx);
  const shell = useQuietThreadShell(scopeThreadRef(source.environmentId, source.threadId));
  const main = useQuietThreadShell(threadRef);
  const [sent, setSent] = useState(false);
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
                latestRunCompletedAt: shell.latestRun?.completedAt ?? null,
              },
        mainSpokeAt: main?.latestUserAuthoredMessageAt ?? null,
        requestCardStatus: card.data?.item?.status ?? null,
      });
  const answered = state === "answered";
  const question = source.questions?.length === 1 ? source.questions[0] : undefined;
  const target = { environmentId: source.environmentId, threadId: source.threadId };

  const send = async (respond: () => Promise<{ _tag: string }>) => {
    setSent(true);
    if ((await respond())._tag === "Failure") setSent(false);
  };
  const approve = (decision: ProviderApprovalDecision) =>
    requestId &&
    send(() =>
      respondToApproval({
        environmentId: target.environmentId,
        input: { threadId: target.threadId, requestId, decision },
      }),
    );
  const answer = (value: string) =>
    requestId &&
    question &&
    send(() =>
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
    state !== "open" || !canOperateThread || requestId === undefined
      ? []
      : source.approval
        ? [
            { label: gt`Approve`, onClick: () => approve("accept") },
            { label: gt`Decline`, onClick: () => approve("decline") },
          ]
        : (question?.options ?? []).map((option) => ({
            label: option.label,
            onClick: () => answer(option.value ?? option.label),
          }));

  return (
    <div
      className={cn(
        "my-1 rounded-xl border bg-card px-3.5 py-3",
        answered && "border-transparent bg-transparent px-0 py-1 text-muted-foreground",
      )}
    >
      <ThreadName source={source} />
      <p className="whitespace-pre-wrap text-sm">{text}</p>
      {answered ? <p className="mt-0.5 text-xs">{gt`Answered`}</p> : null}
      {choices.length > 0 ? (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {choices.map((choice) => (
            <Button key={choice.label} variant="outline" size="sm-pill" onClick={choice.onClick}>
              {choice.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
