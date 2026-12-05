import * as SecureStore from "expo-secure-store";

/**
 * Every keychain item the app reconnects with. A ringing agent call wakes the app on a locked
 * phone, so these must stay readable then.
 */
export const SECRET_KEYS = {
  connectionCatalog: "t3code.connection-catalog.v1",
  legacyConnections: "t3code.connections",
  agentAwarenessDeviceId: "t3code.agent-awareness.device-id",
  analyticsDeviceId: "t3code.analytics.device-id",
  agentAwarenessRegistration: "t3code.agent-awareness.registration",
  recentThreadShortcuts: "t3code.recent-thread-shortcuts",
  preferences: "t3code.preferences",
  preferencesFallback: "t3code.preferences.fallback",
  managedRelayTokens: "t3code.cloud.relay-access-tokens",
  dpopProofKey: "t3code.cloud.dpop-proof-key",
} as const;

/** Readable while the phone is locked, once it has been unlocked since it started. */
export const SECRET_ACCESS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

const MOVED_MARKER = "t3code.secrets.after-first-unlock";

export type SecretKeychain = Pick<typeof SecureStore, "getItemAsync" | "setItemAsync">;

export async function secretsMoved(keychain: SecretKeychain): Promise<boolean> {
  return (await keychain.getItemAsync(MOVED_MARKER).catch(() => null)) === "1";
}

/** Items written before `SECRET_ACCESS` keep the default, readable only while unlocked. */
export async function moveSecretsToAfterFirstUnlock(
  keychain: SecretKeychain,
  keys: ReadonlyArray<string> = Object.values(SECRET_KEYS),
): Promise<void> {
  if (await secretsMoved(keychain)) return;
  for (const key of keys) {
    const value = await keychain.getItemAsync(key);
    if (value !== null) await keychain.setItemAsync(key, value, SECRET_ACCESS);
  }
  await keychain.setItemAsync(MOVED_MARKER, "1", SECRET_ACCESS);
}
