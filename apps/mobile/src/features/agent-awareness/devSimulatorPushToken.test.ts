import { afterEach, expect, it, vi } from "vite-plus/test";

const device = vi.hoisted(() => ({ isDevice: false }));
vi.mock("expo-device", () => device);
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("gives a dev build on a simulator clearly fake tokens", async () => {
  vi.stubGlobal("__DEV__", true);
  const { devSimulatorPushToken } = await import("./devSimulatorPushToken");
  expect(devSimulatorPushToken("alert")).toMatch(/^(deadbeef){8}$/);
  expect(devSimulatorPushToken("voip")).toMatch(/^(feedface){8}$/);
});

it("never fakes a token on a phone or in a release build", async () => {
  vi.stubGlobal("__DEV__", false);
  const release = await import("./devSimulatorPushToken");
  expect(release.devSimulatorPushToken("voip")).toBeNull();

  vi.resetModules();
  vi.stubGlobal("__DEV__", true);
  device.isDevice = true;
  const phone = await import("./devSimulatorPushToken");
  expect(phone.devSimulatorPushToken("alert")).toBeNull();
});
