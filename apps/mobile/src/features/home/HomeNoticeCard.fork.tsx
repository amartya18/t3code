import { useAtom, useAtomValue } from "@effect/atom-react";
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
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { MessageId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type HomeNoticeNotificationSource } from "@t3tools/contracts/homeNotice.fork";
import { type ProviderApprovalDecision } from "@t3tools/contracts/providerPolicy";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { uuidv4 } from "../../lib/uuid";
import { homeQuestionsAtom, homeTurnItemAtom } from "../../state/home";
import type { HomeReply } from "@t3tools/client-runtime/state/home";
import { homeAssistantBubble, HomeReplyGesture } from "./HomeReply.fork";
import {
  HomeTimeHost,
  HomeTimeText,
  HomeTrailMarkdownText,
  useHomeTimeColor,
} from "./HomeTime.fork";
import type { HomeTimeMark } from "@t3tools/client-runtime/state/home-time";
import { cn } from "../../lib/cn";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { resolveMarkdownMediaPreview } from "../../lib/markdownMedia";
import type { MarkdownImageRenderer } from "../../native/SelectableMarkdownText";
import { LinkRequestCard } from "../threads/LinkRequestCard";
import { SecretRequestCard } from "../threads/SecretRequestCard";
import { ThreadMarkdownImage } from "../threads/ThreadMarkdownImage";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { useOpenThreadLink } from "../threads/useOpenThreadLink";
import { useHomeTexting, type HomeNotice } from "./homeTexting.fork";
import { useHomeAnswerRow, type HomeAnswerViewport } from "./homeAnswerViewport.fork";

/** Draws local images from `thread`, which need not be the one on screen. */
export const threadImageRenderer =
  (
    thread: ScopedThreadRef,
    onPressPreview: (source: FilePreviewSource) => void,
    fallback?: MarkdownImageRenderer,
  ): MarkdownImageRenderer =>
  (image) => {
    const media = resolveMarkdownMediaPreview(image.href, {
      environmentId: thread.environmentId,
      threadId: thread.threadId,
      workspaceRoot: null,
      imageEmbed: true,
    });
    if (
      media?.kind !== "image" ||
      !("resource" in media.source) ||
      media.source.resource._tag !== "media-file"
    )
      return fallback?.(image) ?? null;
    return (
      <ThreadMarkdownImage
        environmentId={media.source.environmentId}
        resource={media.source.resource}
        alt={image.alt}
        srcFragment={media.source.srcFragment}
        actionsSource={media.source.actionsSource}
        onPressPreview={onPressPreview}
      />
    );
  };

export function HomeNoticeCard(props: {
  item: HomeNotice;
  setAnswerEditor?: HomeAnswerViewport["setEditor"];
  onReply?: (target: HomeReply) => void;
  createdAt: string;
  mark?: HomeTimeMark | undefined;
  maxWidth: number;
  mainEnvironmentId: EnvironmentId;
  onPressPreview: (source: FilePreviewSource) => void;
}) {
  const { source } = props.item;
  const main = useHomeTexting(props.mainEnvironmentId, props.item.threadId);
  const text = homeNoticeText(source, props.item.summary);
  const target = { id: props.item.id, title: source.title, text, source };
  const markdownStyles = useMarkdownPreviewStyles();
  const timeColor = useHomeTimeColor("notice");
  const renderImage = threadImageRenderer(source, props.onPressPreview);
  if (source.notice !== "ask") {
    const time =
      main && props.mark
        ? { mark: props.mark, color: timeColor, textStyle: markdownStyles.nativeTextStyle }
        : null;
    const content = (
      <View className={main ? homeAssistantBubble : "mb-3 px-1"}>
        {source.notice === "failure" ? (
          <ThreadName source={source} mainEnvironmentId={props.mainEnvironmentId} />
        ) : null}
        <HomeTimeHost time={time} maxWidth={props.maxWidth}>
          <HomeTrailMarkdownText
            markdown={text}
            textStyle={markdownStyles.nativeTextStyle}
            renderImage={renderImage}
          />
        </HomeTimeHost>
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
      texting={main}
      setAnswerEditor={props.setAnswerEditor}
      onReply={props.onReply}
      createdAt={props.createdAt}
      mark={main ? props.mark : undefined}
      mainEnvironmentId={props.mainEnvironmentId}
      mainThreadId={props.item.threadId}
    />
  );
}

const projected = (item: OrchestrationV2TurnItem): OrchestrationV2ProjectedTurnItem => ({
  position: 0,
  visibility: "local",
  sourceThreadId: item.threadId,
  sourceItemId: item.id,
  item,
});

// Through Main's environment, so a linked thread opens even when the phone isn't paired with its machine.
function ThreadName(props: {
  source: HomeNoticeNotificationSource;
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
      {props.source.notice === "failure" ? (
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
  setAnswerEditor?: HomeAnswerViewport["setEditor"];
  texting: boolean;
  onReply?: (target: HomeReply) => void;
  createdAt: string;
  mark?: HomeTimeMark | undefined;
  mainEnvironmentId: EnvironmentId;
  mainThreadId: ThreadId;
}) {
  const { source, text, id } = props.target;
  const answerRow = useHomeAnswerRow(props.setAnswerEditor);
  const routeThreadKey = scopedThreadKey(props.mainEnvironmentId, props.mainThreadId);
  const questions = useAtomValue(homeQuestionsAtom(routeThreadKey));
  const number = questions.findIndex((q) => q.itemId === id) + 1;
  const gt = useGT();
  const iconColor = useAppearancePreferences().themeVariables["--color-icon-subtle"];
  const canOperate = useEnvironmentScope(source.environmentId, AuthOrchestrationOperateScope);
  const shell = useQuietThreadShell(scopeThreadRef(source.environmentId, source.threadId));
  const main = useQuietThreadStructure(
    source.requestId === undefined
      ? scopeThreadRef(props.mainEnvironmentId, props.mainThreadId)
      : null,
  );
  const answerAtom = homeAnswerAtom(JSON.stringify([routeThreadKey, props.target.id]));
  const [{ draft, sent, sending }, setAnswer] = useAtom(answerAtom);
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const respondToApproval = useAtomCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondToUserInput = useAtomCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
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
  const timeColor = useHomeTimeColor(closed ? "closedAsk" : "ask");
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
    submitting || (!sending && !closed && number > 0 && state === "open" && canOperate)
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
    void Haptics.selectionAsync();
    setAnswer({ draft, sent: null, sending: true });
    if ((await respond())._tag === "Failure") {
      setAnswer({ draft, sent: null });
      Dialog.alert(gt`Could not send answer`, gt`Check the question and try again.`);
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
          creationSource: "mobile",
          message: {
            messageId: plainTarget?.messageId ?? MessageId.make(uuidv4()),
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
  const { onReply } = props;
  const time = props.mark ? { mark: props.mark, color: timeColor } : null;
  const timeAt = !time ? null : status ? "status" : choices.length > 0 ? "choices" : "end";
  const prompt = (
    <Text
      selectable
      className={cn(
        "font-sans text-base",
        !props.texting && "leading-6",
        closed ? "text-foreground-muted" : "text-foreground",
      )}
    >
      {text}
    </Text>
  );
  return (
    <View
      className={cn(
        "mb-2 max-w-[92%] self-start gap-1 rounded-[20px] rounded-bl-md border px-3.5 py-3",
        closed ? "border-transparent bg-subtle" : "bg-card-alt",
        !closed && (props.texting && !source.approval ? "border-border" : "border-warning-border"),
        (control?.kind === "card" ||
          (props.texting && (acceptsText || (showAnswer && !choiceAnswer)))) &&
          "w-[92%]",
      )}
    >
      <ThreadName source={source} mainEnvironmentId={props.mainEnvironmentId} number={number} />
      {control?.kind === "card" ? (
        // Outside the reply gesture, whose long press would take the field's paste menu.
        <View className="mt-1" ref={props.texting ? answerRow.ref : undefined}>
          {control.item.type === "secret_request" ? (
            <SecretRequestCard
              environmentId={environmentId}
              projectedItem={projected(control.item)}
              iconColor={iconColor}
              pasteThread={scopeThreadRef(props.mainEnvironmentId, props.mainThreadId)}
              onFocus={props.texting ? answerRow.onFocus : undefined}
              onBlur={props.texting ? answerRow.onBlur : undefined}
            />
          ) : (
            <LinkRequestCard
              environmentId={environmentId}
              projectedItem={projected(control.item)}
              iconColor={iconColor}
            />
          )}
        </View>
      ) : props.texting && onReply ? (
        <HomeReplyGesture target={props.target} onReply={onReply}>
          {prompt}
        </HomeReplyGesture>
      ) : (
        prompt
      )}
      {time && timeAt === "end" ? <HomeTimeText time={time} className="self-end" /> : null}
      {status ? (
        <View
          className={
            choiceAnswer || timeAt === "status"
              ? "flex-row flex-wrap items-baseline gap-x-2"
              : "gap-0.5"
          }
        >
          <Text className="font-sans text-xs text-foreground-muted">{status}</Text>
          {showAnswer && choiceAnswer ? (
            <Text selectable className="font-sans text-base text-foreground">
              {answerText}
            </Text>
          ) : null}
          {time && timeAt === "status" ? <HomeTimeText time={time} className="ml-auto" /> : null}
          {showAnswer && !choiceAnswer ? (
            <Text
              selectable
              className={cn(
                "font-sans text-base text-foreground",
                timeAt === "status" && "mt-0.5 w-full",
              )}
            >
              {answerText}
            </Text>
          ) : null}
        </View>
      ) : null}
      {choices.length > 0 ? (
        <View className="mt-2 flex-row flex-wrap gap-2">
          {choices.map((choice) => (
            <Pressable
              key={choice.label}
              disabled={sending}
              accessibilityRole="button"
              onPress={() =>
                "decision" in choice ? approve(choice.decision) : answer(choice.label, choice.value)
              }
              className="min-h-11 max-w-full justify-center rounded-full border border-border px-4 py-2 active:bg-subtle"
            >
              <Text className="font-t3-medium text-[15px] text-foreground">{choice.label}</Text>
            </Pressable>
          ))}
          {time && timeAt === "choices" ? (
            <HomeTimeText time={time} className="ml-auto self-center" />
          ) : null}
        </View>
      ) : null}
      {acceptsText ? (
        <View
          ref={props.texting ? answerRow.ref : undefined}
          collapsable={!props.texting}
          className={cn(
            "mt-1 flex-row gap-1",
            props.texting ? "items-end" : "min-w-52 items-center",
          )}
        >
          <TextInput
            value={draft}
            editable={!sending}
            onFocus={props.texting ? answerRow.onFocus : undefined}
            onBlur={props.texting ? answerRow.onBlur : undefined}
            onChangeText={(value) => setAnswer({ draft: value, sent: null })}
            accessibilityLabel={gt`Type your answer`}
            placeholder={gt`Type your answer`}
            multiline={props.texting}
            submitBehavior={props.texting ? "newline" : undefined}
            returnKeyType={props.texting ? "default" : "send"}
            onSubmitEditing={props.texting ? undefined : submitText}
            className={cn(
              "min-h-11 flex-1 rounded-xl border border-border px-3 text-base text-foreground",
              props.texting && "max-h-40 py-2.5",
            )}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Send`}
            disabled={sending || !draft.trim()}
            onPress={submitText}
            className="size-11 items-center justify-center rounded-full active:bg-subtle disabled:opacity-40"
          >
            <SymbolView name="arrow.up.circle" size={30} tintColorClassName="accent-foreground" />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
