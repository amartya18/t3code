import {
  ConnectionTransientError,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { AgentCallId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { VoiceModeSettings } from "./voiceSettings";

const spies = vi.hoisted(() => ({ alert: vi.fn(), navigate: vi.fn(), retry: vi.fn() }));
const ios = vi.hoisted(() => ({ version: "26.3" }));

vi.mock("./voiceEngine", async () => {
  const { voiceSupport } = await import("./voiceSupport");
  return {
    get VOICE_SUPPORT() {
      return voiceSupport(true, "ios", ios.version);
    },
  };
});
vi.mock("../../components/ui/Dialog", () => ({ alert: spies.alert }));
vi.mock("../../lib/rootNavigation", () => ({
  rootNavigationRef: { navigate: spies.navigate },
  whenRootNavigationReady: (navigate: () => void) => navigate(),
}));
vi.mock("../../connection/catalog", async () => {
  const { Atom } = await import("effect/reactivity");
  const Effect = await import("effect/Effect");
  return {
    environmentCatalog: {
      catalogValueAtom: Atom.make<unknown>(null),
      stateAtom: Atom.family((_environmentId: string) =>
        Atom.make<unknown>(null).pipe(Atom.keepAlive),
      ),
      retryNow: {
        label: "retry",
        run: (_registry: unknown, environmentId: string) =>
          Effect.sync(() => spies.retry(environmentId)),
      },
    },
  };
});
vi.mock("../../state/shell", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentShell: {
      statusAtom: Atom.family((_environmentId: string) =>
        Atom.make<unknown>(null).pipe(Atom.keepAlive),
      ),
    },
  };
});
vi.mock("../../state/home", async () => {
  const { Atom } = await import("effect/reactivity");
  return { homesAtom: Atom.make<ReadonlyArray<unknown>>([]) };
});
vi.mock("../../state/threads", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    environmentThreadShells: { threadShellsAtom: Atom.make<ReadonlyArray<unknown>>([]) },
    environmentThreads: { stateAtom: () => Atom.make(AsyncResult.initial()) },
  };
});
vi.mock("./voiceSettings", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    storedVoiceSettingsLoaded: Promise.resolve(),
    voiceSettingsOnAtom: Atom.family((_environmentId: string | undefined) =>
      Atom.make<unknown>(null).pipe(Atom.keepAlive),
    ),
  };
});
vi.mock("./voiceSession", async () => {
  const { Atom } = await import("effect/reactivity");
  const { appAtomRegistry } = await import("../../state/atom-registry");
  const voiceSessionAtom = Atom.make<unknown>(null).pipe(Atom.keepAlive);
  return {
    voiceSessionAtom,
    endVoiceSession: () => appAtomRegistry.set(voiceSessionAtom, null),
    startVoiceSession: (
      settings: unknown,
      peer: unknown,
      _view: unknown,
      call: unknown,
      muted: unknown,
      live: boolean,
    ) =>
      appAtomRegistry.set(voiceSessionAtom, {
        settings,
        peer,
        call,
        muted,
        ...(live ? { live } : {}),
      }),
    isOnAgentCall: (callId: string) =>
      (appAtomRegistry.get(voiceSessionAtom) as { call?: { callId: string } } | null)?.call
        ?.callId === callId,
  };
});

const { appAtomRegistry } = await import("../../state/atom-registry");
const { environmentCatalog } = await import("../../connection/catalog");
const { environmentShell } = await import("../../state/shell");
const { homesAtom } = await import("../../state/home");
const { environmentThreadShells } = await import("../../state/threads");
const { voiceSettingsOnAtom } = await import("./voiceSettings");
const { voiceSessionAtom } = await import("./voiceSession");
const { VOICE_CALL_LINK_WAIT_MS, openVoiceCall, takeVoiceCallLink } =
  await import("./homeVoiceCall");

const writable = <A>(atom: unknown) => atom as Atom.Writable<A>;
const environmentId = EnvironmentId.make("env");
const home = { environmentId, threadId: ThreadId.make("home:1") };
const homeShell = {
  environmentId,
  id: home.threadId,
  title: "Home",
  archivedAt: null,
  deletedAt: null,
} as EnvironmentThreadShell;
const settings = { environmentId } as VoiceModeSettings;

const laptop = EnvironmentId.make("laptop");
const caller = { environmentId: laptop, threadId: ThreadId.make("relay") };
const callerShell = {
  environmentId: laptop,
  id: caller.threadId,
  title: "Fix **relay** `3b2dd41`",
  archivedAt: null,
  deletedAt: null,
} as EnvironmentThreadShell;
const laptopSettings = { environmentId: laptop } as VoiceModeSettings;
const agentCall = {
  callId: AgentCallId.make("4f1c3a52-1d0e-4a8b-9a51-3c2d7e6f8a90"),
  callerName: "Fix relay",
  reason: "The deploy failed",
  opener: "Hi.",
};

// What React Navigation parses `t3code://voice` into, given voiceRoutes' `linking: "voice"`.
const voiceLink = () => ({ routes: [{ name: "Home" }, { name: "VoiceCall" }] });

const connected = { phase: "connected", lastFailure: null } as SupervisorConnectionState;
const connecting = { phase: "connecting", lastFailure: null } as SupervisorConnectionState;
const failed = () =>
  ({
    phase: "backoff",
    lastFailure: new ConnectionTransientError({ reason: "transport", detail: "Timed out." }),
  }) as SupervisorConnectionState;

function reach(machine: EnvironmentId, state: SupervisorConnectionState) {
  appAtomRegistry.set(writable(environmentCatalog.stateAtom(machine)), AsyncResult.success(state));
}

function load(machine: EnvironmentId, status: "cached" | "live") {
  appAtomRegistry.set(writable(environmentShell.statusAtom(machine)), status);
}

function connect(shells: ReadonlyArray<EnvironmentThreadShell>, ...found: VoiceModeSettings[]) {
  appAtomRegistry.set(writable(environmentThreadShells.threadShellsAtom), shells);
  for (const machine of [environmentId, laptop]) {
    appAtomRegistry.set(
      writable(voiceSettingsOnAtom(machine)),
      found.find((candidate) => candidate.environmentId === machine) ?? null,
    );
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  appAtomRegistry.set(writable(environmentCatalog.catalogValueAtom), {
    isReady: true,
    entries: new Map([
      [environmentId, { enabled: true, target: { label: "laptop13" } }],
      [laptop, { enabled: true, target: { label: "laptop" } }],
    ]),
  });
  for (const machine of [environmentId, laptop]) {
    reach(machine, connected);
    load(machine, "live");
  }
  appAtomRegistry.set(writable(homesAtom), [home]);
  appAtomRegistry.set(writable(voiceSessionAtom), null);
  connect([]);
});

afterEach(() => {
  vi.useRealTimers();
  ios.version = "26.3";
  spies.alert.mockReset();
  spies.navigate.mockReset();
  spies.retry.mockReset();
});

describe("takeVoiceCallLink", () => {
  it("passes other links through", () => {
    const state = { routes: [{ name: "Home" }, { name: "Settings" }] };
    expect(takeVoiceCallLink(state)).toBe(state);
  });

  it("on a cold launch, starts the call once Home connects, then shows it", async () => {
    expect(takeVoiceCallLink(voiceLink())).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(spies.navigate).not.toHaveBeenCalled();

    connect([homeShell], settings);
    await vi.advanceTimersByTimeAsync(0);
    expect(appAtomRegistry.get(voiceSessionAtom)).toEqual({
      settings,
      peer: { ...home, name: "Home" },
      call: null,
      muted: false,
    });
    expect(spies.navigate).toHaveBeenCalledWith("VoiceCall");
    expect(spies.alert).not.toHaveBeenCalled();
  });

  it("shows a running call without starting another", async () => {
    const running = { peer: caller };
    appAtomRegistry.set(writable(voiceSessionAtom), running);
    takeVoiceCallLink(voiceLink());
    await vi.advanceTimersByTimeAsync(0);
    expect(appAtomRegistry.get(voiceSessionAtom)).toBe(running);
    expect(spies.navigate).toHaveBeenCalledWith("VoiceCall");
  });

  it.each([
    { title: "Home isn't connected", shells: [], found: [settings] },
    { title: "No Voice project", shells: [homeShell], found: [laptopSettings] },
  ])("alerts $title", async ({ title, shells, found }) => {
    connect(shells, ...found);
    takeVoiceCallLink(voiceLink());
    await vi.advanceTimersByTimeAsync(VOICE_CALL_LINK_WAIT_MS);
    expect(spies.navigate).not.toHaveBeenCalled();
    expect(spies.alert).toHaveBeenCalledWith(title, expect.any(String));
  });
});

it("lets only an outgoing Live call to Main start without a Voice project", async () => {
  connect([homeShell]);
  const unavailable = Promise.all([
    openVoiceCall({ peer: home, waitMs: 0 }),
    openVoiceCall({ peer: home, waitMs: 0, live: true, agentCall }),
    openVoiceCall({ peer: caller, waitMs: 0, live: true }),
  ]);
  await vi.advanceTimersByTimeAsync(0);
  await expect(unavailable).resolves.toEqual([false, false, false]);
  expect(appAtomRegistry.get(voiceSessionAtom)).toBeNull();
  await expect(openVoiceCall({ peer: home, waitMs: 0, live: true })).resolves.toBe(true);
  expect(appAtomRegistry.get(voiceSessionAtom)).toMatchObject({ peer: home, call: null });
});

describe.each([
  { version: "26.3", regular: true },
  { version: "26.4", regular: false },
  { version: "26.6", regular: false },
  { version: "27.0", regular: false },
])("calls on iOS $version", ({ version, regular }) => {
  const calls = [
    { name: "the voice button with GPT-Live off", options: { peer: home, live: false } },
    { name: "the Shortcut", options: {} },
    { name: "Recents", options: { peer: { threadId: caller.threadId } } },
    { name: "an agent's call", options: { peer: caller, agentCall } },
    { name: "an agent's call from Main", options: { peer: home, agentCall, live: true } },
  ];

  beforeEach(() => {
    ios.version = version;
    connect([homeShell, callerShell], settings, laptopSettings);
  });

  it("starts GPT-Live from the voice button", async () => {
    await expect(openVoiceCall({ peer: home, waitMs: 0, live: true })).resolves.toBe(true);
    expect(appAtomRegistry.get(voiceSessionAtom)).toMatchObject({ peer: home, live: true });
    expect(spies.alert).not.toHaveBeenCalled();
  });

  it.each(calls)(`${regular ? "uses" : "refuses"} regular voice for $name`, async ({ options }) => {
    await expect(openVoiceCall({ ...options, waitMs: 0 })).resolves.toBe(regular);
    const session = appAtomRegistry.get(voiceSessionAtom);
    if (regular) {
      expect(session).not.toBeNull();
      expect(session).not.toHaveProperty("live");
      expect(spies.alert).not.toHaveBeenCalled();
    } else {
      expect(session).toBeNull();
      expect(spies.alert).toHaveBeenCalledExactlyOnceWith(
        "Voice is off on iOS 26.4 and later, where it crashes for now",
        expect.stringContaining("GPT-Live"),
      );
    }
  });
});

describe("openVoiceCall with another thread", () => {
  it("answers an agent's call on the Voice project of the caller's own machine, muted if Amar muted it", async () => {
    connect([homeShell, callerShell], settings, laptopSettings);
    const wanted = () => ({ muted: true });
    const opened = openVoiceCall({ peer: caller, waitMs: 1_000, agentCall, wanted });
    await expect(opened).resolves.toBe(true);
    expect(appAtomRegistry.get(voiceSessionAtom)).toEqual({
      settings: laptopSettings,
      peer: { ...caller, name: "Fix relay" },
      call: agentCall,
      muted: true,
    });
    expect(spies.navigate).toHaveBeenCalledWith("VoiceCall");
  });

  it("calls a thread back from Recents by its id alone, named after its title", async () => {
    connect([callerShell], laptopSettings);
    const peer = { threadId: caller.threadId };
    await expect(openVoiceCall({ peer, waitMs: 1_000 })).resolves.toBe(true);
    expect(appAtomRegistry.get(voiceSessionAtom)).toEqual({
      settings: laptopSettings,
      peer: { ...caller, name: "Fix relay" },
      call: null,
      muted: false,
    });
  });

  it.each([
    { title: "No Voice project", shells: [homeShell], status: "live" },
    { title: "That thread isn't connected", shells: [callerShell], status: "cached" },
  ] as const)(
    "alerts $title and reports that nothing opened",
    async ({ title, shells, status }) => {
      connect(shells, settings);
      load(laptop, status);
      const opened = openVoiceCall({ peer: caller, waitMs: 1_000, agentCall });
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(opened).resolves.toBe(false);
      expect(appAtomRegistry.get(voiceSessionAtom)).toBeNull();
      expect(spies.alert).toHaveBeenCalledWith(title, expect.any(String));
    },
  );

  it.each([
    { name: "came online", shells: [callerShell] },
    { name: "never came online", shells: [] },
  ])("starts and says nothing when the call ended before its thread $name", async ({ shells }) => {
    let want: { muted: boolean } | null = { muted: false };
    const wanted = () => want;
    const opened = openVoiceCall({ peer: caller, waitMs: 1_000, agentCall, wanted });
    want = null;
    connect(shells, laptopSettings);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(opened).resolves.toBe(false);
    expect(appAtomRegistry.get(voiceSessionAtom)).toBeNull();
    expect(spies.navigate).not.toHaveBeenCalled();
    expect(spies.alert).not.toHaveBeenCalled();
  });

  it("refuses an agent's call while Amar's own session is live", async () => {
    connect([homeShell], settings);
    const running = { peer: home, call: null };
    appAtomRegistry.set(writable(voiceSessionAtom), running);
    await expect(openVoiceCall({ peer: home, waitMs: 1_000, agentCall })).resolves.toBe(false);
    expect(appAtomRegistry.get(voiceSessionAtom)).toBe(running);
    expect(spies.navigate).not.toHaveBeenCalled();
  });
});

describe("openVoiceCall from Recents", () => {
  const recents = (threadId: string) => ({
    peer: { threadId: ThreadId.make(threadId) },
    waitMs: 1_000,
  });
  const callingHome = { settings, peer: { ...home, name: "Home" }, call: null, muted: false };

  it("calls today's Home back for any Home thread id", async () => {
    connect([homeShell], settings);
    await expect(openVoiceCall(recents("home:old"))).resolves.toBe(true);
    expect(appAtomRegistry.get(voiceSessionAtom)).toEqual(callingHome);
  });

  it("calls Home in place of an archived thread", async () => {
    connect([homeShell, { ...callerShell, archivedAt: "2026-12-01T00:00:00.000Z" }], settings);
    await expect(openVoiceCall(recents(caller.threadId))).resolves.toBe(true);
    expect(appAtomRegistry.get(voiceSessionAtom)).toEqual(callingHome);
  });

  it("calls Home in place of a missing thread, once every machine's threads are loaded", async () => {
    connect([homeShell], settings, laptopSettings);
    load(laptop, "cached");
    reach(laptop, connecting);
    const opened = openVoiceCall({ ...recents(caller.threadId), waitMs: VOICE_CALL_LINK_WAIT_MS });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(appAtomRegistry.get(voiceSessionAtom)).toBeNull();

    load(laptop, "live");
    await expect(opened).resolves.toBe(true);
    expect(appAtomRegistry.get(voiceSessionAtom)).toEqual(callingHome);
  });

  it("finds the thread on a machine that loads its threads after the call back", async () => {
    connect([homeShell], settings, laptopSettings);
    load(laptop, "cached");
    reach(laptop, connecting);
    const opened = openVoiceCall({ ...recents(caller.threadId), waitMs: VOICE_CALL_LINK_WAIT_MS });
    await vi.advanceTimersByTimeAsync(1_000);

    connect([homeShell, callerShell], settings, laptopSettings);
    await expect(opened).resolves.toBe(true);
    expect(appAtomRegistry.get(voiceSessionAtom)).toMatchObject({ peer: { ...caller } });
  });
});

describe("a call Amar places", () => {
  it("shows the call while its machine connects, and keeps it once connected", async () => {
    connect([homeShell], settings);
    reach(environmentId, connecting);
    takeVoiceCallLink(voiceLink());
    await vi.advanceTimersByTimeAsync(0);
    expect(spies.navigate).toHaveBeenCalledWith("VoiceCall");
    expect(appAtomRegistry.get(voiceSessionAtom)).not.toBeNull();

    await vi.advanceTimersByTimeAsync(5_000);
    reach(environmentId, connected);
    await vi.advanceTimersByTimeAsync(VOICE_CALL_LINK_WAIT_MS);
    expect(appAtomRegistry.get(voiceSessionAtom)).not.toBeNull();
    expect(spies.alert).not.toHaveBeenCalled();
  });

  it("retries an earlier failure, then hangs up at once and names the machine when it fails again", async () => {
    connect([homeShell], settings);
    reach(environmentId, failed());
    await expect(openVoiceCall({ waitMs: VOICE_CALL_LINK_WAIT_MS })).resolves.toBe(true);
    expect(spies.retry).toHaveBeenCalledWith(environmentId);
    expect(spies.navigate).toHaveBeenCalledWith("VoiceCall");

    reach(environmentId, failed());
    await vi.advanceTimersByTimeAsync(0);
    expect(appAtomRegistry.get(voiceSessionAtom)).toBeNull();
    expect(spies.alert).toHaveBeenCalledWith(
      "laptop13 isn't connected",
      "The voice call needs laptop13. Try again once it's online.",
    );
  });

  it("starts no call when its machine failed before its threads loaded", async () => {
    reach(environmentId, connecting);
    const opened = openVoiceCall({ waitMs: VOICE_CALL_LINK_WAIT_MS });
    await vi.advanceTimersByTimeAsync(0);
    reach(environmentId, failed());
    connect([homeShell], settings);
    await vi.advanceTimersByTimeAsync(0);
    await expect(opened).resolves.toBe(false);
    expect(spies.navigate).not.toHaveBeenCalled();
    expect(spies.alert).toHaveBeenCalledWith("laptop13 isn't connected", expect.any(String));
  });

  it("leaves a call Amar already hung up alone", async () => {
    connect([homeShell], settings);
    reach(environmentId, connecting);
    await openVoiceCall({ waitMs: VOICE_CALL_LINK_WAIT_MS });
    appAtomRegistry.set(writable(voiceSessionAtom), null);

    reach(environmentId, failed());
    await vi.advanceTimersByTimeAsync(0);
    expect(spies.alert).not.toHaveBeenCalled();
  });
});

describe("a call Amar answers", () => {
  it("connects at once to a caller the thread list leaves out, such as an idle helper", async () => {
    connect([homeShell], settings, laptopSettings);
    const opened = openVoiceCall({ peer: caller, waitMs: VOICE_CALL_LINK_WAIT_MS, agentCall });
    await vi.advanceTimersByTimeAsync(0);
    expect(appAtomRegistry.get(voiceSessionAtom)).toEqual({
      settings: laptopSettings,
      peer: { ...caller, name: "Fix relay" },
      call: agentCall,
      muted: false,
    });
    await expect(opened).resolves.toBe(true);
    expect(spies.alert).not.toHaveBeenCalled();
  });

  it("waits through a failed attempt for the caller's machine", async () => {
    connect([homeShell, callerShell], settings, laptopSettings);
    reach(laptop, failed());
    const opened = openVoiceCall({ peer: caller, waitMs: VOICE_CALL_LINK_WAIT_MS, agentCall });
    await expect(opened).resolves.toBe(true);
    expect(spies.retry).not.toHaveBeenCalled();
    expect(spies.alert).not.toHaveBeenCalled();
  });
});
