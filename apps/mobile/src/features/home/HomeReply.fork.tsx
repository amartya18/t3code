import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, MessageId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { homeQuestionsAtom } from "../../state/home";
import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  clearComposerDraftContent,
  getComposerDraftSnapshot,
} from "../../state/use-composer-drafts";
import { homeReplyAnswer, homeReplyAtom, type HomeReply } from "@t3tools/client-runtime/state/home";
import { requestThreadMessageJump } from "../threads/threadMessageJump";

export function HomeReplyGesture(props: {
  target: HomeReply;
  onReply: (target: HomeReply) => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const { target, onReply } = props;
  const reply = () => onReply(target);
  const offset = useSharedValue(0);
  const gesture = usePanGesture({
    activeOffsetX: 12,
    failOffsetY: [-12, 12],
    onUpdate: (event) => {
      offset.set(Math.min(34, Math.max(0, event.translationX * 0.5)));
    },
    onDeactivate: (event) => {
      offset.set(withTiming(0, { duration: 150 }));
      if (!event.canceled && event.translationX >= 55 && Math.abs(event.translationY) < 30)
        runOnJS(reply)();
    },
  });
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }));
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View collapsable={false} style={style}>
        <Menu
          shouldOpenOnLongPress
          actions={[
            { id: "reply", title: gt`Reply`, image: "arrowshape.turn.up.left" },
            { id: "copy", title: gt`Copy`, image: "doc.on.doc" },
          ]}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "reply") reply();
            if (nativeEvent.event === "copy") copyTextWithHaptic(target.text);
          }}
        >
          <Pressable accessible={false}>
            {props.children}
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={gt`Reply to ${{ message: target.text }}`}
              accessibilityActions={[{ name: "activate", label: gt`Reply` }]}
              onAccessibilityAction={({ nativeEvent }) => {
                if (nativeEvent.actionName === "activate") reply();
              }}
              pointerEvents="none"
              style={StyleSheet.absoluteFill}
            />
          </Pressable>
        </Menu>
      </Animated.View>
    </GestureDetector>
  );
}

export function HomeReplyPreview(props: {
  threadKey: string;
  reply: HomeReply;
  onCancel: () => void;
}) {
  const gt = useGT();
  const { threadKey, reply } = props;
  const questions = useAtomValue(homeQuestionsAtom(threadKey));
  const stale = reply.source?.notice === "ask" && !questions.some((q) => q.itemId === reply.id);
  return (
    <View className="mx-4 mb-2 flex-row items-center rounded-2xl bg-subtle pl-3">
      <Pressable
        accessibilityRole="button"
        className="flex-1 gap-0.5 py-2 active:opacity-60"
        onPress={() => requestThreadMessageJump(threadKey, MessageId.make(reply.id))}
      >
        <Text className="font-t3-medium text-[13px] text-foreground" numberOfLines={1}>
          {stale ? gt`Question no longer open` : gt`Replying to ${{ name: reply.title }}`}
        </Text>
        <Text className="text-[13px] text-foreground-muted" numberOfLines={2}>
          {reply.text}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Cancel reply`}
        className="size-11 items-center justify-center active:opacity-60"
        onPress={props.onCancel}
      >
        <SymbolView name="xmark" size={13} tintColorClassName="accent-foreground-muted" />
      </Pressable>
    </View>
  );
}

export function useSubmitHomeReply() {
  const gt = useGT();
  const respond = useAtomCommand(threadEnvironment.respondToUserInput, { reportFailure: false });
  return async (
    threadKey: string,
    draftKey: string,
    reply: HomeReply,
    stillSendable?: () => boolean,
  ) => {
    const question = appAtomRegistry
      .get(homeQuestionsAtom(threadKey))
      .find((q) => q.itemId === reply.id);
    if (!question) {
      Dialog.alert(gt`Question no longer open`, gt`Nothing sent. Your draft is still here.`);
      return true;
    }
    const draft = getComposerDraftSnapshot(draftKey);
    const answer = homeReplyAnswer(question.source, draft.text);
    if (
      !answer ||
      draft.attachments.length ||
      draft.context ||
      !readEnvironmentScope(answer.environmentId, AuthOrchestrationOperateScope)
    )
      return false;
    const result = await respond(answer);
    if (result._tag === "Failure") {
      Dialog.alert(gt`Could not send answer`, gt`Check the question and try again.`);
    } else if (
      stillSendable?.() !== false &&
      getComposerDraftSnapshot(draftKey).text === draft.text
    ) {
      clearComposerDraftContent(draftKey);
      if (appAtomRegistry.get(homeReplyAtom(threadKey)) === reply)
        appAtomRegistry.set(homeReplyAtom(threadKey), null);
    }
    return true;
  };
}
