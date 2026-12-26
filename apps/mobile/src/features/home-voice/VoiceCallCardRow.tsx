import { useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Haptics from "expo-haptics";
import { msg, part, plural, useGT, useMessages } from "gt-react-native";
import { Pressable, View, type ColorValue } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useThreadShell } from "../../state/entities";
import { callSpan, type VoiceCallCard } from "./groupVoiceRelays";
import { VoiceCallSymbol } from "./VoiceCallSymbol";

export function VoiceCallCardRow(props: {
  readonly card: VoiceCallCard;
  readonly environmentId: EnvironmentId;
  readonly homeThreadId: ThreadId;
  readonly time: string;
  readonly bubbleColor: ColorValue;
  readonly maxWidth: number | "85%";
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { card } = props;
  const { minutes } = callSpan(
    useThreadShell(scopeThreadRef(props.environmentId, card.voiceThreadId)),
    card.relayTimes,
  );
  const title = gt`Voice call`;
  const summary = m(
    msg`${plural({ requests: card.requests }, { one: part`${{ requests: card.requests }} request`, other: part`${{ requests: card.requests }} requests` })} · ${{ minutes }} min`,
  );
  const preview = card.preview.home ? gt`Home: ${{ text: card.preview.text }}` : card.preview.text;
  return (
    <View className="mb-2 items-end">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Voice call, ${{ summary }}. ${{ preview }}`}
        accessibilityHint={gt`Opens the whole call.`}
        className="min-w-0 flex-row items-center gap-2.5 rounded-[20px] px-3.5 py-2.5"
        style={{ backgroundColor: props.bubbleColor, maxWidth: props.maxWidth }}
        onPress={() => {
          void Haptics.selectionAsync();
          navigation.navigate("VoiceCallTranscript", {
            environmentId: String(props.environmentId),
            threadId: String(card.voiceThreadId),
            homeThreadId: String(props.homeThreadId),
          });
        }}
      >
        <VoiceCallSymbol
          name="waveform"
          size={16}
          tintColorClassName="accent-user-bubble-foreground-muted"
        />
        <View className="min-w-0 shrink gap-0.5">
          <View className="flex-row items-center gap-1.5">
            <Text className="font-t3-medium text-sm text-user-bubble-foreground">{title}</Text>
            <Text numberOfLines={1} className="shrink text-sm text-user-bubble-foreground-muted">
              {summary}
            </Text>
          </View>
          <Text numberOfLines={1} className="text-sm text-user-bubble-foreground">
            {preview}
          </Text>
        </View>
        <SymbolView
          name="chevron.right"
          size={11}
          weight="semibold"
          tintColorClassName="accent-user-bubble-foreground-muted"
          type="monochrome"
        />
      </Pressable>
      <Text className="mt-1 pr-0.5 font-t3-medium text-xs tabular-nums text-foreground-secondary">
        {props.time}
      </Text>
    </View>
  );
}
