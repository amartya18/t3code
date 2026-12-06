import { afterEach, expect, it, vi } from "vite-plus/test";

const native = {
  addListener: vi.fn(),
  simulateIncoming: vi.fn<(payload: Readonly<Record<string, unknown>>) => Promise<void>>(() =>
    Promise.resolve(),
  ),
};

vi.mock("expo", () => ({ requireOptionalNativeModule: () => native }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("runs a simulated push through the native PushKit path in dev builds", async () => {
  vi.stubGlobal("__DEV__", true);
  const { voipCalls } = await import("./index");
  const payload = { callId: "a7f3c1d2-0000-4000-8000-000000000001", callerName: "Home" };

  await voipCalls!.simulateIncoming!(payload);

  expect(native.simulateIncoming).toHaveBeenCalledWith(payload);
});

it("has no simulated pushes in release builds", async () => {
  vi.stubGlobal("__DEV__", false);
  const { voipCalls } = await import("./index");

  expect(voipCalls!.simulateIncoming).toBeUndefined();
});
