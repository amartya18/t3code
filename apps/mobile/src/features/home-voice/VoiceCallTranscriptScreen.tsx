import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { useEnvironmentThread } from "../../state/threads";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { callMinutes } from "./groupVoiceRelays";
import { useCallLog, VoiceTranscriptList } from "./VoiceTranscriptList";
import { callTranscript } from "./voiceTranscript";

type VoiceCallTranscriptParams = {
  readonly environmentId: string;
  readonly threadId: string;
  readonly homeThreadId: string;
};

export function VoiceCallTranscriptScreen({ route }: StaticScreenProps<VoiceCallTranscriptParams>) {
  const gt = useGT();
  const navigation = useNavigation();
  const formatTime = useMessageTimeFormatter();
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const threadId = ThreadId.make(route.params.threadId);
  const voice = useEnvironmentThread(environmentId, threadId);
  const home = useEnvironmentThread(environmentId, ThreadId.make(route.params.homeThreadId));
  const data = Option.getOrNull(voice.data);
  const { messages, tools } = useCallLog(data);
  const homeMessages =
    Option.getOrNull(home.data)?.messages.map((message) => ({
      ...message,
      createdAtMs: DateTime.toEpochMillis(message.createdAt),
    })) ?? [];
  const lines = callTranscript({ threadId, messages, tools }, homeMessages);
  const times = messages.map((message) => message.createdAtMs);
  const startedAt = times.length === 0 ? null : DateTime.makeUnsafe(Math.min(...times));
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt`Voice call`}
        subtitle={
          startedAt === null
            ? null
            : gt`${{ time: formatTime(DateTime.formatIso(startedAt)) }} · ${{ minutes: callMinutes(times) }} min`
        }
        onBack={() => navigation.goBack()}
      />
      {lines.length > 0 ? (
        <VoiceTranscriptList lines={lines} environmentId={environmentId} />
      ) : (
        <View className="flex-1 items-center justify-center px-6">
          {data === null && voice.status !== "deleted" ? (
            <AppActivityIndicator />
          ) : (
            <Text className="text-center text-sm text-foreground-muted">
              {gt`Nothing was said in this call.`}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}
