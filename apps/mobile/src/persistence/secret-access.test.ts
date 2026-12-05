import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo-secure-store", () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 4 }));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("react-native", () => ({ AppState: { currentState: "active" }, Platform: { OS: "ios" } }));

import { whenSecretsReadable } from "../lib/protectedData";
import { moveSecretsToAfterFirstUnlock, SECRET_KEYS, type SecretKeychain } from "./secret-access";

interface Item {
  readonly value: string;
  readonly access: unknown;
}

function fakeKeychain(items: Record<string, string>) {
  const stored = new Map<string, Item>(
    Object.entries(items).map(([key, value]) => [key, { value, access: "whenUnlocked" }]),
  );
  let locked = false;
  let failWritesAfter = Number.POSITIVE_INFINITY;
  const writes: string[] = [];
  const keychain: SecretKeychain = {
    getItemAsync: async (key) => {
      const item = stored.get(key);
      if (item !== undefined && locked && item.access === "whenUnlocked") {
        throw new Error("User interaction is not allowed.");
      }
      return item?.value ?? null;
    },
    setItemAsync: async (key, value, options) => {
      if (writes.length >= failWritesAfter) throw new Error("interrupted");
      writes.push(key);
      stored.set(key, { value, access: options?.keychainAccessible ?? "whenUnlocked" });
    },
  };
  return {
    keychain,
    stored,
    writes,
    lock: () => (locked = true),
    unlock: () => (locked = false),
    failWritesAfter: (count: number) => (failWritesAfter = count),
  };
}

const catalog = SECRET_KEYS.connectionCatalog;
const deviceId = SECRET_KEYS.agentAwarenessDeviceId;

describe("moveSecretsToAfterFirstUnlock", () => {
  it("rewrites every stored secret, unchanged, to stay readable while locked", async () => {
    const fake = fakeKeychain({ [catalog]: "catalog", [deviceId]: "device", other: "untouched" });

    await moveSecretsToAfterFirstUnlock(fake.keychain);

    expect(fake.stored.get(catalog)).toEqual({ value: "catalog", access: 4 });
    expect(fake.stored.get(deviceId)).toEqual({ value: "device", access: 4 });
    expect(fake.stored.get("other")?.access).toBe("whenUnlocked");
    expect(fake.stored.has(SECRET_KEYS.dpopProofKey)).toBe(false);
  });

  it("does it once", async () => {
    const fake = fakeKeychain({ [catalog]: "catalog" });
    await moveSecretsToAfterFirstUnlock(fake.keychain);
    const after = fake.writes.length;

    await moveSecretsToAfterFirstUnlock(fake.keychain);

    expect(fake.writes).toHaveLength(after);
  });

  it("finishes on the next run after an interrupted one", async () => {
    const fake = fakeKeychain({ [catalog]: "catalog", [deviceId]: "device" });
    fake.failWritesAfter(1);
    await expect(moveSecretsToAfterFirstUnlock(fake.keychain)).rejects.toThrow("interrupted");
    expect(fake.stored.get(deviceId)?.access).toBe("whenUnlocked");

    fake.failWritesAfter(Number.POSITIVE_INFINITY);
    await moveSecretsToAfterFirstUnlock(fake.keychain);

    expect(fake.stored.get(catalog)).toEqual({ value: "catalog", access: 4 });
    expect(fake.stored.get(deviceId)).toEqual({ value: "device", access: 4 });
  });
});

describe("whenSecretsReadable", () => {
  it("lets a locked launch start at once after the secrets moved", async () => {
    const fake = fakeKeychain({ [catalog]: "catalog" });
    await moveSecretsToAfterFirstUnlock(fake.keychain);
    fake.lock();
    const unlocked = vi.fn(() => new Promise<void>(() => {}));

    await whenSecretsReadable(fake.keychain, unlocked);

    expect(unlocked).not.toHaveBeenCalled();
    await expect(fake.keychain.getItemAsync(catalog)).resolves.toBe("catalog");
  });

  it("waits for the unlock before the secrets moved, then moves them", async () => {
    const fake = fakeKeychain({ [catalog]: "catalog" });
    fake.lock();
    const unlock = Promise.withResolvers<void>();
    let ready = false;

    const startup = whenSecretsReadable(fake.keychain, () => unlock.promise).then(() => {
      ready = true;
    });
    await Promise.resolve();
    expect(ready).toBe(false);

    fake.unlock();
    unlock.resolve();
    await startup;
    expect(fake.stored.get(catalog)).toEqual({ value: "catalog", access: 4 });
  });
});
