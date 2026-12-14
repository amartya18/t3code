import { requireOptionalNativeModule } from "expo";
import * as SecureStore from "expo-secure-store";
import { AppState, Platform } from "react-native";

import {
  moveSecretsToAfterFirstUnlock,
  secretsMoved,
  type SecretKeychain,
} from "../persistence/secret-access";

const NativeControls = requireOptionalNativeModule<{
  readonly isProtectedDataAvailable?: () => Promise<boolean>;
}>("T3NativeControls");

let protectedDataAvailable: Promise<void> | undefined;

export function isProtectedDataAvailableSync(): boolean {
  return Platform.OS !== "ios" || AppState.currentState === "active";
}

// A locked iOS background launch cannot read startup storage. Cache readiness
// for this launch only; later device locks do not pause an initialized runtime.
export function whenProtectedDataAvailable(): Promise<void> {
  protectedDataAvailable ??= new Promise((resolve) => {
    const isAvailable = NativeControls?.isProtectedDataAvailable;
    if (isProtectedDataAvailableSync()) {
      resolve();
      return;
    }
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") done();
    });
    function done() {
      subscription.remove();
      resolve();
    }
    isAvailable?.().then(
      (available) => {
        if (available) done();
      },
      () => {
        // A failed check does not establish readiness; activation still can.
      },
    );
  });
  return protectedDataAvailable;
}

export async function whenSecretsReadable(
  keychain: SecretKeychain = SecureStore,
  unlocked: () => Promise<void> = whenProtectedDataAvailable,
): Promise<void> {
  if (await secretsMoved(keychain)) return;
  await unlocked();
  await moveSecretsToAfterFirstUnlock(keychain).catch((error: unknown) => {
    console.warn("[protected-data] moving secrets to after-first-unlock failed", error);
  });
}
