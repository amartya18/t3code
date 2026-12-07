import type { RelayDeviceRegistrationRequest } from "@t3tools/contracts/relay";
import * as Application from "expo-application";

type PushTarget = Pick<RelayDeviceRegistrationRequest, "bundleId" | "apsEnvironment">;

// A dev client's Expo config comes from Metro, which can name another bundle ID. An ad hoc dev
// client also gets production push tokens. The installed app's own profile has both right.
export async function installedPushTarget(): Promise<PushTarget> {
  const environment = await Application.getIosPushNotificationServiceEnvironmentAsync().catch(
    () => null,
  );
  return {
    ...(Application.applicationId === null ? {} : { bundleId: Application.applicationId }),
    ...(environment === null
      ? {}
      : { apsEnvironment: environment === "production" ? "production" : "sandbox" }),
  };
}
