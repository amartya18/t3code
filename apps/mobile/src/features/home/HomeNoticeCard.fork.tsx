import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { homeAskState, homeNoticeText, mainSentAt } from "@t3tools/client-runtime/state/home";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type HomeNoticeNotificationSource,
  type ProviderApprovalDecision,
  type ThreadId,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { homeQuestionsAtom } from "../../state/home";
import type { HomeReply } from "@t3tools/client-runtime/state/home";
import { HomeReplyGesture } from "./HomeReply.fork";
import { cn } from "../../lib/cn";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useQuietThreadShell } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { useOpenThreadLink } from "../threads/useOpenThreadLink";
import type { HomeNotice } from "./homeTexting.fork";

export function HomeNoticeCard(props: {
  item: HomeNotice;
  onReply?: (target: HomeReply) => void;
  createdAt: string;
  mainEnvironmentId: EnvironmentId;
}) {
  const { source } = props.item;
  const text = homeNoticeText(source, props.item.summary);
  const target = { id: props.item.id, title: source.title, text, source };
  const markdownStyles = useMarkdownPreviewStyles();
  if (source.notice !== "ask") {
    const content = (
      <View
        className={
          props.onReply
            ? "mb-2 max-w-[88%] self-start rounded-[20px] rounded-bl-md bg-subtle px-3.5 py-2.5"
            : "mb-3 px-1"
        }
      >
        <ThreadName
          source={source}
          failed={source.notice === "failure"}
          mainEnvironmentId={props.mainEnvironmentId}
        />
        <SelectableMarkdownText markdown={text} textStyle={markdownStyles.nativeTextStyle} />
      </View>
    );
    return props.onReply ? (
      <HomeReplyGesture target={target} onReply={props.onReply}>
        {content}
      </HomeReplyGesture>
    ) : (
      content
    );
  }
  return (
    <HomeAsk
      target={target}
      onReply={props.onReply}
      createdAt={props.createdAt}
      mainEnvironmentId={props.mainEnvironmentId}
      mainThreadId={props.item.threadId}
    />
  );
}

// Through Main's environment, so a linked thread opens even when the phone isn't paired with its machine.
function ThreadName(props: {
  source: HomeNoticeNotificationSource;
  failed?: boolean;
  number?: number;
  mainEnvironmentId: EnvironmentId;
}) {
  const gt = useGT();
  const openThread = useOpenThreadLink(props.mainEnvironmentId);
  return (
    <Pressable
      accessibilityRole="link"
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={() => {
        void Haptics.selectionAsync();
        openThread(props.source, props.source.title);
      }}
      className="mb-1 flex-row items-center gap-1 self-start active:opacity-60"
    >
      <Text numberOfLines={1} className="shrink font-t3-medium text-sm text-foreground-muted">
        {props.number ? `${props.number} · ` : null}
        {props.source.title}
      </Text>
      {props.failed ? (
        <Text className="font-sans text-sm text-danger-foreground">{gt`· failed`}</Text>
      ) : null}
      <SymbolView
        name="chevron.right"
        size={11}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
        weight="semibold"
      />
    </Pressable>
  );
}

function HomeAsk(props: {
  target: HomeReply & { source: HomeNoticeNotificationSource };
  onReply?: (target: HomeReply) => void;
  createdAt: string;
  mainEnvironmentId: EnvironmentId;
  mainThreadId: ThreadId;
}) {
  const { source, text, id } = props.target;
  const questions = useAtomValue(
    homeQuestionsAtom(scopedThreadKey(props.mainEnvironmentId, props.mainThreadId)),
  );
  const number = questions.findIndex((q) => q.itemId === id) + 1;
  const gt = useGT();
  const canOperate = useEnvironmentScope(source.environmentId, AuthOrchestrationOperateScope);
  const shell = useQuietThreadShell(scopeThreadRef(source.environmentId, source.threadId));
  const main = useQuietThreadStructure(
    source.requestId === undefined
      ? scopeThreadRef(props.mainEnvironmentId, props.mainThreadId)
      : null,
  );
  const [sent, setSent] = useState<string | null>(null);
  const sending = useRef(false);
  const respondToApproval = useAtomCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondToUserInput = useAtomCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const { requestId, requestItemId } = source;
  const pendingRequestId = shell?.source.pendingRuntimeRequest?.id ?? null;
  const card = useEnvironmentQuery(
    sent || requestId === undefined || requestItemId === undefined || pendingRequestId === requestId
      ? null
      : orchestrationEnvironment.turnItem({
          environmentId: source.environmentId,
          input: {
            threadId: source.threadId,
            itemId: requestItemId,
            revision: shell?.updatedAt ?? "unloaded",
          },
        }),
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
    void Haptics.selectionAsync();
    setSent(label);
    if ((await respond())._tag === "Failure") {
      sending.current = false;
      setSent(null);
      Dialog.alert(gt`Could not send answer`, gt`Check the question and try again.`);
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
        input: { threadId: target.threadId, requestId, answers: { [question.id]: value } },
      }),
    );

  const choices =
    closed || state !== "open" || !canOperate || requestId === undefined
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

  const { onReply } = props;
  const content = (
    <View
      className={cn(
        "mb-2 max-w-[92%] self-start gap-1 rounded-[20px] rounded-bl-md border px-3.5 py-3",
        closed ? "border-transparent bg-subtle" : "border-warning-border bg-card-alt",
      )}
    >
      <ThreadName source={source} mainEnvironmentId={props.mainEnvironmentId} number={number} />
      <Text
        selectable
        className={cn(
          "font-sans text-base leading-6",
          closed ? "text-foreground-muted" : "text-foreground",
        )}
      >
        {text}
      </Text>
      {closed ? (
        <Text className="font-sans text-xs text-foreground-muted">
          {sent
            ? gt`Answered · ${{ answer: sent }}`
            : state === "answered"
              ? gt`Answered`
              : gt`Closed`}
        </Text>
      ) : null}
      {choices.length > 0 ? (
        <View className="mt-2 flex-row flex-wrap gap-2">
          {choices.map((choice) => (
            <Pressable
              key={choice.label}
              accessibilityRole="button"
              onPress={() =>
                "decision" in choice ? approve(choice.decision) : answer(choice.label, choice.value)
              }
              className="min-h-11 max-w-full justify-center rounded-full border border-border px-4 py-2 active:bg-subtle"
            >
              <Text className="font-t3-medium text-[15px] text-foreground">{choice.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {!closed && number > 0 && choices.length === 0 && onReply ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => onReply(props.target)}
          className="min-h-11 justify-center self-start active:opacity-60"
        >
          <Text className="font-t3-medium text-sm text-foreground">{gt`Reply in chat`}</Text>
        </Pressable>
      ) : null}
    </View>
  );
  return !closed && number > 0 && onReply ? (
    <HomeReplyGesture target={props.target} onReply={onReply}>
      {content}
    </HomeReplyGesture>
  ) : (
    content
  );
}
