import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { MessageId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Haptics from "expo-haptics";
import { part, plural, useGT } from "gt-react-native";
import { Keyboard, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { homeQuestionsAtom } from "../../state/home";
import { selectWorkspaceDetail } from "../layout/workspace/workspace-detail-selection";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";

function QuestionCount({ threadKey }: { threadKey: string }) {
  const gt = useGT();
  const questions = useAtomValue(homeQuestionsAtom(threadKey));
  const count = questions.length;
  if (!count) return null;
  const label = gt`${plural({ count }, { one: part`${{ count }} question`, other: part`${{ count }} questions` })}`;
  const jump = (itemId: string) => {
    void Haptics.selectionAsync();
    Keyboard.dismiss();
    requestThreadMessageJump(threadKey, MessageId.make(itemId));
  };
  const button = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      className="h-11 flex-row items-center gap-1 px-2 active:opacity-60"
    >
      <SymbolView name="questionmark.bubble" size={15} tintColorClassName="accent-foreground" />
      <Text className="font-t3-medium text-sm tabular-nums text-foreground">{count}</Text>
      <SymbolView name="chevron.down" size={10} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
  return (
    <Menu
      hitSlop={{ top: 3, bottom: 3, left: 0, right: 0 }}
      title={gt`Jump to a question`}
      actions={questions.map(({ itemId, source, text }, index) => ({
        id: itemId,
        title: `${index + 1} · ${source.title}`,
        subtitle: text,
      }))}
      onPressAction={({ nativeEvent }) => {
        const question = questions.find(({ itemId }) => itemId === nativeEvent.event);
        if (question) jump(question.itemId);
      }}
    >
      {button}
    </Menu>
  );
}

export function HomeSessionActions(props: {
  environmentId: EnvironmentId;
  main: ThreadId;
  orchestrator: ThreadId;
  inMain: boolean;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, main, orchestrator, inMain } = props;
  const label = inMain ? gt`Orchestrator` : gt`Back to Main`;
  return (
    <View className="flex-row items-center">
      {inMain ? <QuestionCount threadKey={scopedThreadKey(environmentId, main)} /> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        className={
          inMain
            ? "h-11 flex-row items-center gap-1 px-2 active:opacity-60"
            : "size-[44px] items-center justify-center active:opacity-60 android:size-[48px]"
        }
        onPress={() => {
          void Haptics.selectionAsync();
          Keyboard.dismiss();
          navigation.dispatch(
            selectWorkspaceDetail({
              name: "Thread",
              params: { environmentId, threadId: inMain ? orchestrator : main },
            }),
          );
        }}
      >
        {inMain ? (
          <Text numberOfLines={1} className="font-t3-medium text-sm text-foreground">
            {label}
          </Text>
        ) : (
          <SymbolView name="house" size={20} tintColorClassName="accent-foreground" />
        )}
      </Pressable>
    </View>
  );
}
