import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { useThreadShell } from "../../state/entities";
import { startOpeningEnvironmentThread, useEnvironmentThread } from "../../state/threads";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";
import { callSpan } from "./groupVoiceRelays";
import { useCallLog, VoiceTranscriptList } from "./VoiceTranscriptList";
import { playbackRecordAtom } from "./voicePlayback";
import { callTranscript } from "./voiceTranscript";

type VoiceCallTranscriptParams = {
  readonly environmentId: string;
  readonly threadId: string;
  readonly homeThreadId: string;
};

export function VoiceCallTranscriptScreen({ route }: StaticScreenProps<VoiceCallTranscriptParams>) {
  const gt = useGT();
  const navigation = useNavigation();
  const openLinkedThread = useOpenLinkedThread();
  const formatTime = useMessageTimeFormatter();
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const threadId = ThreadId.make(route.params.threadId);
  const thread = scopeThreadRef(environmentId, threadId);
  const voice = useEnvironmentThread(environmentId, threadId);
  const shell = useThreadShell(thread);
  const record = useAtomValue(playbackRecordAtom(thread));
  const home = useEnvironmentThread(environmentId, ThreadId.make(route.params.homeThreadId));
  const data = Option.getOrNull(voice.data);
  const { messages, tools } = useCallLog(data);
  const homeMessages =
    Option.getOrNull(home.data)?.messages.map((message) => ({
      ...message,
      createdAtMs: DateTime.toEpochMillis(message.createdAt),
    })) ?? [];
  const lines = callTranscript({ threadId, messages, tools }, homeMessages, record);
  const times = messages.map((message) => message.createdAtMs);
  const span = shell === null && times.length === 0 ? null : callSpan(shell, times);
  const loading = data === null && voice.status !== "deleted" && Option.isNone(voice.error);
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt`Voice call`}
        subtitle={
          span === null
            ? null
            : gt`${{ time: formatTime(DateTime.formatIso(DateTime.makeUnsafe(span.startMs))) }} · ${{ minutes: span.minutes }} min`
        }
        onBack={() => navigation.goBack()}
        actions={[
          {
            accessibilityLabel: gt`Open thread`,
            icon: "arrow.up.right",
            onPress: () => {
              startOpeningEnvironmentThread(environmentId, threadId);
              openLinkedThread({
                environmentId: String(environmentId),
                threadId: String(threadId),
              });
            },
          },
        ]}
      />
      {lines.length > 0 ? (
        <VoiceTranscriptList lines={lines} environmentId={environmentId} underAppBar />
      ) : (
        <View className="flex-1 items-center justify-center px-6">
          {loading ? (
            <AppActivityIndicator />
          ) : (
            <Text className="text-center text-sm text-foreground-muted">
              {data === null
                ? gt`This call could not be loaded.`
                : gt`Nothing was said in this call.`}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}
