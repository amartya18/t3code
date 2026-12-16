import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { PILL_WAVE } from "./callWave";
import { useVoiceOffline } from "./useVoiceSpeech";
import {
  HangUpButton,
  MuteButton,
  MicWaveform,
  SessionSettingsButton,
  useVoiceWave,
  VoiceClockTitle,
} from "./VoiceCallControls";
import { useVoiceModelOptions } from "./voiceModels";
import { voiceSessionAtom, type VoiceSession } from "./voiceSession";

export function HomeVoicePill(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly top: number;
}) {
  const session = useAtomValue(voiceSessionAtom);
  if (
    session?.peer.environmentId !== props.environmentId ||
    session.peer.threadId !== props.threadId
  ) {
    return null;
  }
  return <MinimizedCall session={session} top={props.top} />;
}

function MinimizedCall(props: { readonly session: VoiceSession; readonly top: number }) {
  const { session, top } = props;
  const gt = useGT();
  const navigation = useNavigation();
  const offline = useVoiceOffline(session.thread);
  const { selected } = useVoiceModelOptions();
  const status = offline
    ? gt`Reconnecting`
    : session.muted
      ? gt`Muted`
      : session.live
        ? "GPT-Live"
        : null;
  const title = gt`Voice session`;

  return (
    <View
      className="absolute left-3 right-3 z-30 flex-row items-center gap-2 rounded-full border border-border-subtle bg-card p-1.5 shadow-md shadow-black/15"
      style={{ top }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={status === null ? title : `${title}, ${status}`}
        accessibilityHint={gt`Opens the voice session`}
        onPress={() => navigation.navigate("VoiceCall")}
        className="min-w-0 flex-1 flex-row items-center gap-2.5 active:opacity-70"
      >
        <View className="size-11 items-center justify-center rounded-full bg-subtle-strong">
          <ProviderIcon
            provider={session.live ? "codex" : selected?.providerDriver}
            iconUrl={session.live ? undefined : selected?.providerIconUrl}
            size={20}
          />
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <VoiceClockTitle session={session} className="font-t3-bold text-base" />
          <View className="h-[17px] justify-center">
            {status === null ? (
              <PillWave />
            ) : (
              <Text numberOfLines={1} className="text-xs text-foreground-muted">
                {status}
              </Text>
            )}
          </View>
        </View>
      </Pressable>
      {session.live ? null : <SessionSettingsButton size={40} />}
      <MuteButton muted={session.muted} size={40} />
      <HangUpButton size={40} />
    </View>
  );
}

function PillWave() {
  return <MicWaveform heights={PILL_WAVE} wave={useVoiceWave()} />;
}
