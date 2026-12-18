import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isHomeThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { homesAtom, homeEnvironment } from "../../state/home";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { liveVoice, liveVoiceError } from "./liveVoice";
import { cn } from "../../lib/cn";
import { openVoiceCall } from "./homeVoiceCall";
import { VoiceCallSymbol } from "./VoiceCallSymbol";
import { prepareVoiceOnce, VOICE_SUPPORT } from "./voiceEngine";
import { useVoiceModeSettings, voiceIdAtom, liveVoiceSettingAtom } from "./voiceSettings";

export function HomeVoiceSlot(props: {
  readonly thread: EnvironmentThreadShell;
  readonly large: boolean;
  readonly hasContent: boolean;
  readonly children: ReactNode;
}) {
  if (props.hasContent || VOICE_SUPPORT === "unavailable" || !isHomeThreadId(props.thread.id)) {
    return props.children;
  }
  return <HomeVoiceButton home={props.thread} large={props.large} />;
}

function HomeVoiceButton(props: {
  readonly home: EnvironmentThreadShell;
  readonly large: boolean;
}) {
  const { home, large } = props;
  const gt = useGT();
  const voiceId = useAtomValue(voiceIdAtom);
  const live = useAtomValue(liveVoiceSettingAtom(home.environmentId));
  const hosts = useAtomValue(homesAtom);
  const permitted = useAtomValue(homeEnvironment.liveVoice.permissionAtom(home.environmentId));
  const config = useAtomValue(serverEnvironment.configValueAtom(home.environmentId));
  const host = hosts.find((h) => h.environmentId === home.environmentId && h.threadId === home.id);
  const ready = useVoiceModeSettings() !== null || live;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the native voice models before the first call
  useEffect(() => {
    if (ready && !live) void prepareVoiceOnce(voiceId);
  }, [ready, voiceId, live]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={ready ? gt`Start voice mode` : gt`Voice mode, no Voice project found`}
      className={cn(
        "h-11 shrink-0 items-center justify-center active:opacity-70",
        large ? "w-[62px]" : "w-11",
      )}
      onPress={() => {
        if (live && (!liveVoice || !permitted || config?.liveVoice !== "available"))
          return Dialog.alert(liveVoiceError("setup"));
        if (live && !host?.orchestratorThreadId) return Dialog.alert(liveVoiceError("changed"));
        void openVoiceCall({
          peer: { environmentId: home.environmentId, threadId: home.id },
          waitMs: 0,
          live,
        });
      }}
    >
      <View
        className={cn(
          "items-center justify-center rounded-full",
          large ? "size-11" : "size-[30px]",
          ready ? "bg-primary" : "bg-foreground/12 opacity-40",
        )}
      >
        <VoiceCallSymbol
          name="waveform"
          size={large ? 20 : 15}
          tintColorClassName={ready ? "accent-primary-foreground" : "accent-foreground"}
        />
      </View>
    </Pressable>
  );
}
