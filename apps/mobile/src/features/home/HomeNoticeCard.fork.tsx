import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { homeAskState, mainSentAt } from "@t3tools/client-runtime/state/home";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type HomeNoticeNotificationSource,
  type ProviderApprovalDecision,
  type ThreadId,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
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
  createdAt: string;
  mainEnvironmentId: EnvironmentId;
}) {
  const { source } = props.item;
  const text = source.text ?? props.item.summary;
  const markdownStyles = useMarkdownPreviewStyles();
  if (source.notice !== "ask") {
    return (
      <View className="mb-3 px-1">
        <ThreadName
          source={source}
          failed={source.notice === "failure"}
          mainEnvironmentId={props.mainEnvironmentId}
        />
        <SelectableMarkdownText markdown={text} textStyle={markdownStyles.nativeTextStyle} />
      </View>
    );
  }
  return (
    <HomeAsk
      source={source}
      text={text}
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
  source: HomeNoticeNotificationSource;
  text: string;
  createdAt: string;
  mainEnvironmentId: EnvironmentId;
  mainThreadId: ThreadId;
}) {
  const { source, text } = props;
  const gt = useGT();
  const canOperate = useEnvironmentScope(source.environmentId, AuthOrchestrationOperateScope);
  const shell = useQuietThreadShell(scopeThreadRef(source.environmentId, source.threadId));
  const main = useQuietThreadStructure(
    source.requestId === undefined
      ? scopeThreadRef(props.mainEnvironmentId, props.mainThreadId)
      : null,
  );
  const [sent, setSent] = useState(false);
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
  const closed = state === "answered" || state === "closed";
  const question = source.questions?.length === 1 ? source.questions[0] : undefined;
  const target = { environmentId: source.environmentId, threadId: source.threadId };

  const send = async (respond: () => Promise<{ _tag: string }>) => {
    void Haptics.selectionAsync();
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
        input: { threadId: target.threadId, requestId, answers: { [question.id]: value } },
      }),
    );

  const choices =
    state !== "open" || !canOperate || requestId === undefined
      ? []
      : source.approval
        ? [
            { label: gt`Approve`, onPress: () => approve("accept") },
            { label: gt`Decline`, onPress: () => approve("decline") },
          ]
        : (question?.options ?? []).map((option) => ({
            label: option.label,
            onPress: () => answer(option.value ?? option.label),
          }));

  return (
    <View
      className={cn(
        "mb-3",
        closed ? "px-1" : "gap-1 rounded-[20px] border border-border bg-card-alt p-4",
      )}
    >
      <ThreadName source={source} mainEnvironmentId={props.mainEnvironmentId} />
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
          {state === "answered" ? gt`Answered` : gt`Closed`}
        </Text>
      ) : null}
      {choices.length > 0 ? (
        <View className="mt-2 flex-row flex-wrap gap-2">
          {choices.map((choice) => (
            <Pressable
              key={choice.label}
              accessibilityRole="button"
              onPress={choice.onPress}
              className="h-10 justify-center rounded-full border border-border px-4 active:bg-subtle"
            >
              <Text className="font-t3-medium text-[15px] text-foreground">{choice.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}
