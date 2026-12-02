import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";

import { ProviderIcon } from "../../components/ProviderIcon";
import type { CallPhase } from "./callPhase";
import { callStatus } from "./callStatus";
import {
  STATUS_ENTERING,
  STATUS_EXITING,
  StatusWord,
  useStatusWord,
  useSteadyStatus,
} from "./CallStatusLine";
import { PILL_WAVE } from "./callWave";
import { useVoiceConnection } from "./useVoiceCall";
import { voicePhaseAtom } from "./useVoiceSpeech";
import {
  HangUpButton,
  MuteButton,
  SessionSettingsButton,
  useVoiceWave,
  VoiceClockTitle,
  VoiceWaveform,
} from "./VoiceCallControls";
import { useVoiceModelOptions } from "./voiceModels";
import { VoiceRenderProfiler } from "./voiceRenderProfiler";
import { voiceSessionAtom, type VoiceSession } from "./voiceSession";
import { useVoiceModeSettings } from "./voiceSettings";

/** Fork hook on Home's thread: the minimized call, below the header. Tap returns to the call. */
export function HomeVoicePill(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly top: number;
}) {
  const session = useAtomValue(voiceSessionAtom);
  if (
    session === null ||
    session.home.environmentId !== props.environmentId ||
    session.home.threadId !== props.threadId
  ) {
    return null;
  }
  return (
    <VoiceRenderProfiler id="pill">
      <LayoutAnimationConfig skipExiting>
        <MinimizedCall session={session} top={props.top} />
      </LayoutAnimationConfig>
    </VoiceRenderProfiler>
  );
}

function MinimizedCall(props: { readonly session: VoiceSession; readonly top: number }) {
  const gt = useGT();
  const navigation = useNavigation();
  const connection = useVoiceConnection(props.session.thread);
  const settings = useVoiceModeSettings();
  const { selected } = useVoiceModelOptions(settings, settings?.environmentId ?? null);
  const phase = useAtomValue(voicePhaseAtom);
  const status = useSteadyStatus(callStatus(phase, props.session.muted, connection.offline));
  const word = useStatusWord();
  const title = gt("Voice session");

  return (
    <View
      className="absolute left-3 right-3 z-30 flex-row items-center gap-2 rounded-full border border-border-subtle bg-card py-1.5 pl-1.5 pr-1.5 shadow-md shadow-black/15"
      style={{ top: props.top }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={status === null ? title : `${title}, ${word(status)}`}
        accessibilityHint={gt("Opens the voice session")}
        onPress={() => navigation.navigate("VoiceCall")}
        className="min-w-0 flex-1 flex-row items-center gap-2.5 active:opacity-70"
      >
        <View className="size-11 items-center justify-center rounded-full bg-subtle-strong">
          <ProviderIcon
            provider={selected?.providerDriver}
            iconUrl={selected?.providerIconUrl}
            size={20}
          />
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <VoiceClockTitle session={props.session} className="font-t3-bold text-base" />
          <View className="h-[17px] flex-row items-center gap-2">
            {status === "muted" || status === "reconnecting" ? null : <PillWave phase={phase} />}
            {status === null ? null : (
              <Animated.View
                key={status}
                entering={STATUS_ENTERING}
                exiting={STATUS_EXITING}
                className="min-w-0 shrink"
              >
                <StatusWord status={status} size="pill" />
              </Animated.View>
            )}
          </View>
        </View>
      </Pressable>
      <SessionSettingsButton size={40} />
      <MuteButton muted={props.session.muted} size={40} />
      <HangUpButton size={40} />
    </View>
  );
}

function PillWave(props: { readonly phase: CallPhase | null }) {
  return <VoiceWaveform heights={PILL_WAVE} wave={useVoiceWave("pill", props.phase)} />;
}
