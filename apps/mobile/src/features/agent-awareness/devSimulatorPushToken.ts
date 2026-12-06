import * as Device from "expo-device";
import { Platform } from "react-native";

const FAKE_TOKENS = { alert: "deadbeef".repeat(8), voip: "feedface".repeat(8) } as const;

/**
 * iOS simulators get no APNs or VoIP token, so a dev build there registers a fake one, which a dev
 * server's APNs sink (T3CODE_DEV_APNS_SINK) accepts. Never in release.
 */
export function devSimulatorPushToken(kind: keyof typeof FAKE_TOKENS): string | null {
  return __DEV__ && Platform.OS === "ios" && !Device.isDevice ? FAKE_TOKENS[kind] : null;
}
