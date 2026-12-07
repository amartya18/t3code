import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  isProtectedDataAvailable: vi.fn(async () => false),
  addEventListener: vi.fn(),
}));

vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 4,
  getItemAsync: async (key: string) => (key === "t3code.secrets.after-first-unlock" ? "1" : null),
}));
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({ isProtectedDataAvailable: mocks.isProtectedDataAvailable }),
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: { currentState: "background", addEventListener: mocks.addEventListener },
}));
vi.mock("../persistence/layer", () => ({ layer: Layer.empty }));
vi.mock("../features/cloud/dpop", () => ({ layer: Layer.empty }));
vi.mock("../features/cloud/managedRelayLayer", () => ({ layer: () => Layer.empty }));
vi.mock("../features/cloud/publicConfig", () => ({
  resolveCloudPublicConfig: () => ({ relay: { url: null } }),
}));
vi.mock("../features/observability/tracing", () => ({ layer: Layer.empty }));
vi.mock("@t3tools/client-runtime/rpc", () => ({ layerRemoteHttpClient: () => Layer.empty }));

const { runtime } = await import("./runtime");

it("starts a locked launch at once when its secrets stay readable while locked", async () => {
  await expect(runtime.runPromise(Effect.succeed("ready"))).resolves.toBe("ready");
  expect(mocks.isProtectedDataAvailable).not.toHaveBeenCalled();
  expect(mocks.addEventListener).not.toHaveBeenCalled();
  await runtime.dispose();
});
