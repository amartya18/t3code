import { createNativeStackScreen } from "@react-navigation/native-stack";

import { modalRoute, pageRoute, sheetRoute } from "../layout/route-options";
import { VoiceCallScreen } from "./VoiceCallScreen";
import { VoiceCallTranscriptScreen } from "./VoiceCallTranscriptScreen";
import { VoiceSessionSheet } from "./HomeVoiceSettingsSection";

export const HOME_VOICE_SCREENS = {
  VoiceCall: createNativeStackScreen({
    screen: VoiceCallScreen,
    linking: "voice",
    options: { ...modalRoute(), gestureEnabled: false },
  }),
  VoiceCallTranscript: createNativeStackScreen({
    screen: VoiceCallTranscriptScreen,
    options: pageRoute(),
  }),
  VoiceSessionSettings: createNativeStackScreen({
    screen: VoiceSessionSheet,
    options: sheetRoute({ detent: 0.5, androidMaxDetent: 0.5 }),
  }),
};
