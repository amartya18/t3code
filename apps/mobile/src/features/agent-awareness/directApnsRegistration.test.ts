import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { scopeRequiredError } from "@t3tools/client-runtime/rpc";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import type { RelayDeviceRegistrationRequest } from "@t3tools/contracts/relay";

const mocks = vi.hoisted(() => ({
  runAtomCommand: vi.fn(),
  environmentIds: [] as string[],
  generations: new Map<string, number>(),
  catalogListeners: [] as Array<() => void>,
  shownCards: 1,
  installed: { bundleId: null, environment: null } as {
    bundleId: string | null;
    environment: string | null;
  },
  grantsOperate: false as boolean | null,
}));

vi.mock("./devSimulatorPushToken", () => ({ devSimulatorPushToken: () => null }));
vi.mock("expo-application", () => ({
  get applicationId() {
    return mocks.installed.bundleId;
  },
  getIosPushNotificationServiceEnvironmentAsync: async () => mocks.installed.environment,
}));
vi.mock("./agentLiveActivity", () => ({
  dismissEndedAgentLiveActivities: () => undefined,
  getAgentLiveActivities: () => Array.from({ length: mocks.shownCards }),
}));

vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: mocks.runAtomCommand,
}));
vi.mock("@t3tools/client-runtime/state/connections", () => ({
  enabledEnvironmentIds: () => mocks.environmentIds,
}));
vi.mock("../../connection/catalog", () => ({
  environmentCatalog: {
    catalogValueAtom: Symbol("catalog"),
    sessionGenerationAtom: (environmentId: string) => ({ generationOf: environmentId }),
  },
}));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: {
    get: (atom: unknown) => {
      if (typeof atom !== "object" || atom === null) return {};
      if ("generationOf" in atom) return mocks.generations.get(String(atom.generationOf)) ?? 1;
      if ("sessionOf" in atom) {
        return mocks.grantsOperate === null
          ? { _tag: "Failure", cause: Cause.fail(new Error("network")) }
          : {
              _tag: "Success",
              value: {
                authenticated: true,
                scopes: mocks.grantsOperate ? ["orchestration:operate"] : [],
              },
            };
      }
      return {};
    },
    subscribe: (_atom: unknown, listener: () => void) => {
      mocks.catalogListeners.push(listener);
      return () => undefined;
    },
  },
}));
vi.mock("../../state/session", () => ({
  environmentSession: {
    sessionStateAtom: (environmentId: string) => ({ sessionOf: environmentId }),
  },
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    registerPushDevice: { label: "register" },
    unregisterPushDevice: { label: "unregister" },
    registerPushLiveActivity: { label: "register-live-activity" },
    registerPushVoipToken: { label: "register-voip" },
    clearPushVoipToken: { label: "clear-voip" },
  },
}));

import {
  __resetDirectApnsRegistrationForTest,
  forgetDirectApnsEnvironments,
  isDirectApnsRegistered,
  registerDirectApnsDevice,
  registerDirectLiveActivity,
  setDirectApnsVoip,
  toPushDeviceRegistration,
} from "./directApnsRegistration";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");

const request = (
  overrides: Partial<RelayDeviceRegistrationRequest> = {},
): RelayDeviceRegistrationRequest => ({
  deviceId: "device-1",
  label: "iPhone",
  platform: "ios",
  iosMajorVersion: 18,
  bundleId: "com.example.t3code",
  apsEnvironment: "sandbox",
  pushToken: "ab".repeat(32),
  preferences: {
    liveActivitiesEnabled: true,
    notificationsEnabled: true,
    notifyOnApproval: true,
    notifyOnInput: false,
    notifyOnCompletion: true,
    notifyOnFailure: true,
  },
  ...overrides,
});

beforeEach(() => {
  mocks.runAtomCommand.mockReset();
  mocks.runAtomCommand.mockResolvedValue({ _tag: "Success" });
  mocks.environmentIds = [ENV_A, ENV_B];
  mocks.generations.clear();
  mocks.catalogListeners.length = 0;
  mocks.shownCards = 1;
  mocks.installed = { bundleId: null, environment: null };
  mocks.grantsOperate = false;
  __resetDirectApnsRegistrationForTest();
});

afterEach(() => {
  vi.useRealTimers();
});

const sent = () =>
  mocks.runAtomCommand.mock.calls.map(([, command, target]) => [
    command.label,
    target.environmentId,
    target.input,
  ]);

describe("toPushDeviceRegistration", () => {
  it("maps the relay registration onto the direct push registration", () => {
    expect(toPushDeviceRegistration(request())).toEqual({
      deviceId: "device-1",
      apnsToken: "ab".repeat(32),
      apsEnvironment: "sandbox",
      bundleId: "com.example.t3code",
      platform: "ios",
      liveActivitiesEnabled: true,
      notificationsEnabled: true,
      notifyOnApproval: true,
      notifyOnInput: false,
      notifyOnCompletion: true,
      notifyOnFailure: true,
    });
  });

  it("has nothing to register without a token, bundle ID or APNs environment, or on Android", () => {
    const { pushToken: _token, ...withoutToken } = request();
    expect(toPushDeviceRegistration(withoutToken)).toBeNull();
    const { bundleId: _bundle, ...withoutBundle } = request();
    expect(toPushDeviceRegistration(withoutBundle)).toBeNull();
    const { apsEnvironment: _env, ...withoutEnvironment } = request();
    expect(toPushDeviceRegistration(withoutEnvironment)).toBeNull();
    expect(
      toPushDeviceRegistration(
        request({
          platform: "android",
          androidApiLevel: 35,
        } as Partial<RelayDeviceRegistrationRequest>),
      ),
    ).toBeNull();
  });
});

describe("registerDirectApnsDevice", () => {
  it("registers with every connected environment", async () => {
    await registerDirectApnsDevice(request());
    expect(mocks.runAtomCommand.mock.calls.map(([, , target]) => target.environmentId)).toEqual([
      ENV_A,
      ENV_B,
    ]);
    expect(mocks.runAtomCommand.mock.calls[0]?.[2].input.apnsToken).toBe("ab".repeat(32));
  });

  it("skips environments that already hold this exact registration, and resends on change", async () => {
    mocks.environmentIds = [ENV_A];
    await registerDirectApnsDevice(request());
    await registerDirectApnsDevice(request());
    expect(mocks.runAtomCommand).toHaveBeenCalledTimes(1);
    await registerDirectApnsDevice(request({ pushToken: "cd".repeat(32) }));
    expect(mocks.runAtomCommand).toHaveBeenCalledTimes(2);
  });

  it("retries an environment whose registration failed and never throws", async () => {
    mocks.environmentIds = [ENV_A];
    mocks.runAtomCommand.mockResolvedValueOnce({ _tag: "Failure" });
    await expect(registerDirectApnsDevice(request())).resolves.toBeUndefined();
    await registerDirectApnsDevice(request());
    expect(mocks.runAtomCommand).toHaveBeenCalledTimes(2);
  });

  it("reports registered only once a server accepted the token", async () => {
    mocks.environmentIds = [ENV_A];
    mocks.runAtomCommand.mockResolvedValueOnce({ _tag: "Failure" });
    await registerDirectApnsDevice(request());
    expect(isDirectApnsRegistered()).toBe(false);
    await registerDirectApnsDevice(request());
    expect(isDirectApnsRegistered()).toBe(true);
  });

  it("registers environments that connect after the token was registered", async () => {
    mocks.environmentIds = [ENV_A];
    await registerDirectApnsDevice(request());
    expect(mocks.runAtomCommand).toHaveBeenCalledTimes(1);
    mocks.environmentIds = [ENV_A, ENV_B];
    mocks.catalogListeners[0]?.();
    await vi.waitFor(() => expect(mocks.runAtomCommand).toHaveBeenCalledTimes(2));
    expect(mocks.runAtomCommand.mock.calls[1]?.[2].environmentId).toBe(ENV_B);
    // A later registration does not stack a second catalog subscription.
    await registerDirectApnsDevice(request({ pushToken: "cd".repeat(32) }));
    expect(mocks.catalogListeners).toHaveLength(1);
  });
});

describe("registerDirectLiveActivity", () => {
  it("sends the card's token only to servers that accepted this device", async () => {
    mocks.runAtomCommand.mockImplementation(async (_registry, _command, target) =>
      target.environmentId === ENV_A ? { _tag: "Success" } : { _tag: "Failure" },
    );
    await registerDirectApnsDevice(request());
    mocks.runAtomCommand.mockClear();
    const registration = { deviceId: "device-1", activityPushToken: "ef".repeat(40) };
    await registerDirectLiveActivity(registration);
    expect(mocks.runAtomCommand.mock.calls.map(([, command, target]) => [command, target])).toEqual(
      [[{ label: "register-live-activity" }, { environmentId: ENV_A, input: registration }]],
    );
  });

  it("sends a card started before any server took the device once one does", async () => {
    mocks.environmentIds = [ENV_A];
    mocks.runAtomCommand.mockResolvedValueOnce({ _tag: "Failure" });
    await registerDirectApnsDevice(request());
    const registration = { deviceId: "device-1", activityPushToken: "ef".repeat(40) };
    await registerDirectLiveActivity(registration);
    expect(sent().filter(([label]) => label === "register-live-activity")).toEqual([]);

    await registerDirectApnsDevice(request());
    expect(sent().slice(-2)).toEqual([
      ["register", ENV_A, toPushDeviceRegistration(request())],
      ["register-live-activity", ENV_A, registration],
    ]);
  });

  it("never brings back the token of a card that has ended", async () => {
    mocks.environmentIds = [ENV_A];
    await registerDirectApnsDevice(request());
    await registerDirectLiveActivity({ deviceId: "device-1", activityPushToken: "ef".repeat(40) });
    mocks.runAtomCommand.mockClear();

    // The card ended, then the server reconnects twice; a later card must not revive it.
    mocks.shownCards = 0;
    mocks.generations.set(ENV_A, 2);
    await registerDirectApnsDevice(request());
    mocks.shownCards = 1;
    mocks.generations.set(ENV_A, 3);
    await registerDirectApnsDevice(request());

    expect(sent().map(([label]) => label)).toEqual(["register", "register"]);
  });
});

const withPreferences = (
  preferences: Partial<RelayDeviceRegistrationRequest["preferences"]>,
  base = request(),
): RelayDeviceRegistrationRequest => ({
  ...base,
  preferences: { ...base.preferences, ...preferences },
});

describe("card-only registration", () => {
  it("keeps the device on every server for its card, with alerts off, while notifications are off", async () => {
    await registerDirectApnsDevice(request());
    mocks.runAtomCommand.mockClear();

    await registerDirectApnsDevice(withPreferences({ notificationsEnabled: false }));
    const cardOnly = { ...toPushDeviceRegistration(request())!, notificationsEnabled: false };
    expect(sent()).toEqual([
      ["register", ENV_A, cardOnly],
      ["register", ENV_B, cardOnly],
    ]);
    expect(isDirectApnsRegistered()).toBe(false);
  });

  it("sends a card started with notifications off to the servers that hold the device", async () => {
    mocks.environmentIds = [ENV_A];
    await registerDirectApnsDevice(withPreferences({ notificationsEnabled: false }));
    const registration = { deviceId: "device-1", activityPushToken: "ef".repeat(40) };
    await registerDirectLiveActivity(registration);
    expect(sent().at(-1)).toEqual(["register-live-activity", ENV_A, registration]);
  });

  it("registers with alerts again once notification permission is back", async () => {
    mocks.environmentIds = [ENV_A];
    await registerDirectApnsDevice(withPreferences({ notificationsEnabled: false }));
    mocks.runAtomCommand.mockClear();
    await registerDirectApnsDevice(request());
    expect(sent()).toEqual([["register", ENV_A, toPushDeviceRegistration(request())]]);
    expect(isDirectApnsRegistered()).toBe(true);
  });

  it("with Live Activities off too, stays until the card still showing is gone, then unregisters", async () => {
    mocks.environmentIds = [ENV_A];
    await registerDirectApnsDevice(withPreferences({ notificationsEnabled: false }));
    mocks.runAtomCommand.mockClear();
    const bothOff = withPreferences({ notificationsEnabled: false, liveActivitiesEnabled: false });
    await registerDirectApnsDevice(bothOff);
    expect(sent()).toEqual([["register", ENV_A, toPushDeviceRegistration(bothOff)]]);

    mocks.runAtomCommand.mockClear();
    mocks.shownCards = 0;
    await registerDirectApnsDevice(bothOff);
    expect(sent()).toEqual([["unregister", ENV_A, { deviceId: "device-1" }]]);

    mocks.runAtomCommand.mockClear();
    const registration = { deviceId: "device-1", activityPushToken: "ef".repeat(40) };
    await registerDirectLiveActivity(registration);
    expect(sent()).toEqual([]);
  });
});

describe("leaving a server's push list", () => {
  it("unregisters once notifications and Live Activities are off with no card, and registers again once permission is back", async () => {
    await registerDirectApnsDevice(request());
    mocks.runAtomCommand.mockClear();
    mocks.shownCards = 0;
    await registerDirectApnsDevice(
      withPreferences({ notificationsEnabled: false, liveActivitiesEnabled: false }),
    );
    expect(sent()).toEqual([
      ["unregister", ENV_A, { deviceId: "device-1" }],
      ["unregister", ENV_B, { deviceId: "device-1" }],
    ]);
    expect(isDirectApnsRegistered()).toBe(false);

    mocks.runAtomCommand.mockClear();
    await registerDirectApnsDevice(request());
    expect(sent().map(([label, environmentId]) => [label, environmentId])).toEqual([
      ["register", ENV_A],
      ["register", ENV_B],
    ]);
  });

  it("stays registered when the token lookup fails while permission is granted", async () => {
    await registerDirectApnsDevice(request());
    mocks.runAtomCommand.mockClear();
    const { pushToken: _token, ...withoutToken } = request();
    await registerDirectApnsDevice(withoutToken);
    expect(sent()).toEqual([]);
    expect(isDirectApnsRegistered()).toBe(true);
  });

  it("stays card-only when the token lookup fails while notifications are off", async () => {
    mocks.environmentIds = [ENV_A];
    await registerDirectApnsDevice(withPreferences({ notificationsEnabled: false }));
    mocks.runAtomCommand.mockClear();
    const { pushToken: _token, ...withoutToken } = withPreferences({ notificationsEnabled: false });
    await registerDirectApnsDevice(withoutToken);
    expect(sent()).toEqual([]);

    const registration = { deviceId: "device-1", activityPushToken: "ef".repeat(40) };
    await registerDirectLiveActivity(registration);
    expect(sent()).toEqual([["register-live-activity", ENV_A, registration]]);
  });

  it("unregisters from a forgotten server without waiting on one that never answers", async () => {
    await registerDirectApnsDevice(request());
    mocks.runAtomCommand.mockClear();
    mocks.runAtomCommand.mockReturnValue(new Promise(() => undefined));
    vi.useFakeTimers();
    const forgotten = forgetDirectApnsEnvironments([ENV_A]);
    await vi.runAllTimersAsync();
    await expect(forgotten).resolves.toBeUndefined();
    expect(sent()).toEqual([["unregister", ENV_A, { deviceId: "device-1" }]]);

    mocks.runAtomCommand.mockReset();
    mocks.runAtomCommand.mockResolvedValue({ _tag: "Success" });
    const registration = { deviceId: "device-1", activityPushToken: "ef".repeat(40) };
    await registerDirectLiveActivity(registration);
    expect(sent()).toEqual([["register-live-activity", ENV_B, registration]]);
  });

  it("forgets a server that never took the device without calling it", async () => {
    mocks.environmentIds = [ENV_A];
    mocks.runAtomCommand.mockResolvedValue({ _tag: "Failure" });
    await registerDirectApnsDevice(request());
    mocks.runAtomCommand.mockClear();
    await forgetDirectApnsEnvironments([ENV_A]);
    expect(mocks.runAtomCommand).not.toHaveBeenCalled();
  });

  it("registers again on each new session, so a re-paired server holds the device", async () => {
    mocks.environmentIds = [ENV_A];
    await registerDirectApnsDevice(request());
    expect(mocks.runAtomCommand).toHaveBeenCalledTimes(1);
    mocks.generations.set(ENV_A, 2);
    mocks.catalogListeners[0]?.();
    await vi.waitFor(() => expect(mocks.runAtomCommand).toHaveBeenCalledTimes(2));
    expect(sent()[1]?.slice(0, 2)).toEqual(["register", ENV_A]);
  });

  it("leaves servers alone on Android", async () => {
    const android = request({
      platform: "android",
      androidApiLevel: 35,
    } as Partial<RelayDeviceRegistrationRequest>);
    await registerDirectApnsDevice(android);
    await forgetDirectApnsEnvironments([ENV_A]);
    expect(mocks.runAtomCommand).not.toHaveBeenCalled();
  });
});

describe("letting agents call", () => {
  const VOIP = "ef".repeat(32);
  const voipCalls = () =>
    sent().filter(([label]) => label === "register-voip" || label === "clear-voip");

  it("gives every server the VoIP token after the device, and a rotated one again", async () => {
    await registerDirectApnsDevice(request());
    mocks.runAtomCommand.mockClear();

    await setDirectApnsVoip({ kind: "on", token: VOIP });
    expect(sent()).toEqual([
      ["register", ENV_A, expect.objectContaining({ deviceId: "device-1" })],
      ["register", ENV_B, expect.objectContaining({ deviceId: "device-1" })],
      ["register-voip", ENV_A, { deviceId: "device-1", voipToken: VOIP }],
      ["register-voip", ENV_B, { deviceId: "device-1", voipToken: VOIP }],
    ]);

    mocks.runAtomCommand.mockClear();
    await setDirectApnsVoip({ kind: "on", token: "ab".repeat(32) });
    expect(voipCalls().map(([, , input]) => input)).toEqual([
      { deviceId: "device-1", voipToken: "ab".repeat(32) },
      { deviceId: "device-1", voipToken: "ab".repeat(32) },
    ]);
  });

  it("clears the token on every server once turned off, and on servers that connect later", async () => {
    mocks.environmentIds = [ENV_A];
    await registerDirectApnsDevice(request());
    await setDirectApnsVoip({ kind: "on", token: VOIP });
    mocks.runAtomCommand.mockClear();

    await setDirectApnsVoip({ kind: "off" });
    expect(voipCalls()).toEqual([["clear-voip", ENV_A, { deviceId: "device-1" }]]);

    mocks.environmentIds = [ENV_A, ENV_B];
    mocks.catalogListeners[0]?.();
    await vi.waitFor(() =>
      expect(voipCalls()).toContainEqual(["clear-voip", ENV_B, { deviceId: "device-1" }]),
    );
  });

  const clearFails = (cause: Cause.Cause<unknown>) =>
    mocks.runAtomCommand.mockImplementation(async (_registry, command) =>
      command.label === "clear-voip" ? { _tag: "Failure", cause } : { _tag: "Success" },
    );

  it("clears the token again on a server that failed to clear it", async () => {
    mocks.environmentIds = [ENV_A];
    await registerDirectApnsDevice(request());
    await setDirectApnsVoip({ kind: "on", token: VOIP });
    clearFails(Cause.fail(new Error("socket closed")));
    await setDirectApnsVoip({ kind: "off" });
    mocks.runAtomCommand.mockReset().mockResolvedValue({ _tag: "Success" });

    await registerDirectApnsDevice(request());
    expect(voipCalls()).toEqual([["clear-voip", ENV_A, { deviceId: "device-1" }]]);
  });

  it("counts a server without agent calls as holding no token to clear", async () => {
    mocks.environmentIds = [ENV_A];
    await registerDirectApnsDevice(request());
    clearFails(Cause.die("Unknown request tag: notifications.clearVoipToken"));
    await setDirectApnsVoip({ kind: "off" });
    mocks.runAtomCommand.mockReset().mockResolvedValue({ _tag: "Success" });

    await registerDirectApnsDevice(request());
    expect(voipCalls()).toEqual([]);
  });

  it("asks a server again when the token did not reach it", async () => {
    mocks.environmentIds = [ENV_A];
    await registerDirectApnsDevice(request());
    mocks.runAtomCommand.mockImplementation(async (_registry, command) =>
      command.label === "register-voip"
        ? { _tag: "Failure", cause: Cause.fail(new Error("socket closed")) }
        : { _tag: "Success" },
    );
    await setDirectApnsVoip({ kind: "on", token: VOIP });
    mocks.runAtomCommand.mockReset().mockResolvedValue({ _tag: "Success" });

    await registerDirectApnsDevice(request());
    expect(voipCalls()).toEqual([
      ["register-voip", ENV_A, { deviceId: "device-1", voipToken: VOIP }],
    ]);
  });

  it.each([
    {
      server: "will not let this session take calls",
      voip: { kind: "on", token: VOIP },
      refused: "register-voip",
      cause: Cause.fail(scopeRequiredError(AuthOrchestrationOperateScope)),
    },
    {
      server: "will not let this session turn calls off",
      voip: { kind: "off" },
      refused: "clear-voip",
      cause: Cause.fail(scopeRequiredError(AuthOrchestrationOperateScope)),
    },
    {
      server: "predates agent calls",
      voip: { kind: "on", token: VOIP },
      refused: "register-voip",
      cause: Cause.die("Unknown request tag: notifications.registerVoipToken"),
    },
  ] as const)(
    "a server that $server still alerts the device and updates its card, without asking again",
    async ({ voip, refused, cause }) => {
      mocks.environmentIds = [ENV_A];
      const card = { deviceId: "device-1", activityPushToken: "ef".repeat(40) };
      await registerDirectLiveActivity(card);
      await setDirectApnsVoip(voip);
      mocks.runAtomCommand.mockImplementation(async (_registry, command) =>
        command.label === refused ? { _tag: "Failure", cause } : { _tag: "Success" },
      );

      await registerDirectApnsDevice(request());
      expect(isDirectApnsRegistered()).toBe(true);
      expect(sent().map(([label]) => label)).toEqual([
        "register",
        refused,
        "register-live-activity",
      ]);

      mocks.runAtomCommand.mockClear();
      await registerDirectApnsDevice(request());
      expect(sent()).toEqual([]);
    },
  );

  it("registers the installed app's bundle ID and push environment over Metro's", async () => {
    mocks.environmentIds = [ENV_A];
    mocks.installed = { bundleId: "com.example.fork.dev", environment: "production" };
    await registerDirectApnsDevice(request());
    expect(sent()).toEqual([
      [
        "register",
        ENV_A,
        expect.objectContaining({
          bundleId: "com.example.fork.dev",
          apsEnvironment: "production",
        }),
      ],
    ]);
  });

  it("asks again when a refusal came from a session lookup that failed, not from the host", async () => {
    mocks.environmentIds = [ENV_A];
    mocks.grantsOperate = null;
    await setDirectApnsVoip({ kind: "on", token: VOIP });
    mocks.runAtomCommand.mockImplementation(async (_registry, command) =>
      command.label === "register-voip"
        ? { _tag: "Failure", cause: Cause.fail(scopeRequiredError(AuthOrchestrationOperateScope)) }
        : { _tag: "Success" },
    );

    await registerDirectApnsDevice(request());
    mocks.runAtomCommand.mockClear();
    await registerDirectApnsDevice(request());
    expect(voipCalls()).toEqual([
      ["register-voip", ENV_A, { deviceId: "device-1", voipToken: VOIP }],
    ]);
  });

  it("keeps the device on every server while agents may call, with alerts, Live Activities and cards off", async () => {
    mocks.shownCards = 0;
    await setDirectApnsVoip({ kind: "on", token: VOIP });
    await registerDirectApnsDevice(
      withPreferences({ notificationsEnabled: false, liveActivitiesEnabled: false }),
    );
    expect(sent().map(([label, environmentId]) => [label, environmentId])).toEqual([
      ["register", ENV_A],
      ["register", ENV_B],
      ["register-voip", ENV_A],
      ["register-voip", ENV_B],
    ]);

    mocks.runAtomCommand.mockClear();
    await setDirectApnsVoip({ kind: "off" });
    expect(sent()).toEqual([
      ["unregister", ENV_A, { deviceId: "device-1" }],
      ["unregister", ENV_B, { deviceId: "device-1" }],
    ]);
  });
});
