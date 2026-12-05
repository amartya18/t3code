import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { VoiceSession, VoiceSessionCall } from "./voiceSession";
import type { VoiceModeSettings } from "./voiceSettings";

const spies = vi.hoisted(() => ({ alert: vi.fn(), navigate: vi.fn() }));

vi.mock("../../components/ui/Dialog", () => ({ alert: spies.alert }));
vi.mock("../../lib/rootNavigation", () => ({
  rootNavigationRef: { navigate: spies.navigate },
  whenRootNavigationReady: (navigate: () => void) => navigate(),
}));
vi.mock("../../state/home", async () => {
  const { Atom } = await import("effect/reactivity");
  return { userHomeAtom: Atom.make<unknown>({ kind: "off" }) };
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
  const byMachine = new Map<string, unknown>();
  return {
    storedVoiceSettingsLoaded: Promise.resolve(),
    voiceModeSettingsOnAtom: (environmentId: string) => {
      if (!byMachine.has(environmentId)) byMachine.set(environmentId, Atom.make<unknown>(null));
      return byMachine.get(environmentId);
    },
  };
});
vi.mock("./voiceSession", async () => {
  const { Atom } = await import("effect/reactivity");
  const { appAtomRegistry } = await import("../../state/atom-registry");
  const voiceSessionAtom = Atom.make<unknown>(null);
  return {
    voiceSessionAtom,
    startVoiceSession: (input: {
      readonly peer: unknown;
      readonly peerName: string;
      readonly settings: unknown;
      readonly call?: unknown;
    }) =>
      appAtomRegistry.set(voiceSessionAtom, {
        peer: input.peer,
        peerName: input.peerName,
        settings: input.settings,
        ...(input.call === null ? {} : { call: input.call }),
      }),
  };
});

const { appAtomRegistry } = await import("../../state/atom-registry");
const { userHomeAtom } = await import("../../state/home");
const { environmentThreadShells } = await import("../../state/threads");
const { voiceModeSettingsOnAtom } = await import("./voiceSettings");
const { voiceSessionAtom } = await import("./voiceSession");
const { VOICE_CALL_LINK_WAIT_MS, firstValue, openVoiceCall, takeVoiceCallLink, voiceCallStart } =
  await import("./homeVoiceCall");

const writable = <A>(atom: unknown) => atom as Atom.Writable<A>;
const environmentId = EnvironmentId.make("env");
const home = { environmentId, threadId: ThreadId.make("home:1") };
const homeShell = { environmentId, id: home.threadId, title: "Home" } as EnvironmentThreadShell;
const settings = { environmentId } as VoiceModeSettings;
const settingsOn = (machine: EnvironmentId) =>
  writable<VoiceModeSettings | null>(voiceModeSettingsOnAtom(machine));

// What React Navigation parses `t3code://voice` into, given voiceRoutes' `linking: "voice"`.
const voiceLink = () => ({ routes: [{ name: "Home" }, { name: "VoiceCall" }] });

function homeConnects() {
  appAtomRegistry.set(writable(userHomeAtom), { kind: "on", ...home });
  appAtomRegistry.set(writable(environmentThreadShells.threadShellsAtom), [homeShell]);
  appAtomRegistry.set(settingsOn(environmentId), settings);
}

beforeEach(() => {
  vi.useFakeTimers();
  appAtomRegistry.set(writable(userHomeAtom), { kind: "off" });
  appAtomRegistry.set(writable(environmentThreadShells.threadShellsAtom), []);
  appAtomRegistry.set(settingsOn(environmentId), null);
  appAtomRegistry.set(writable(voiceSessionAtom), null);
});

afterEach(() => {
  vi.useRealTimers();
  spies.alert.mockReset();
  spies.navigate.mockReset();
});

describe("voiceCallStart", () => {
  it("waits for the peer's thread and a Voice project on its machine", () => {
    const on = (found: VoiceModeSettings | null) => () => found;
    expect(voiceCallStart({ peer: home, shells: [homeShell], settingsOn: on(null) })).toBeNull();
    expect(
      voiceCallStart({ peer: null, shells: [homeShell], settingsOn: on(settings) }),
    ).toBeNull();
    expect(voiceCallStart({ peer: home, shells: [], settingsOn: on(settings) })).toBeNull();
    expect(voiceCallStart({ peer: home, shells: [homeShell], settingsOn: on(settings) })).toEqual({
      settings,
      peerShell: homeShell,
    });
  });
});

describe("firstValue", () => {
  it("resolves with the first value that arrives", async () => {
    const registry = AtomRegistry.make();
    const atom = Atom.make<number | null>(null);
    const value = firstValue(registry, atom, 1_000);
    registry.set(atom, 7);
    await expect(value).resolves.toBe(7);
  });

  it("resolves null when nothing arrives in time", async () => {
    const registry = AtomRegistry.make();
    const value = firstValue(registry, Atom.make<number | null>(null), 1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(value).resolves.toBeNull();
  });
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

    homeConnects();
    await vi.advanceTimersByTimeAsync(0);
    expect(appAtomRegistry.get(voiceSessionAtom)).toEqual({
      peer: home,
      peerName: "Home",
      settings,
    });
    expect(spies.navigate).toHaveBeenCalledWith("VoiceCall");
    expect(spies.alert).not.toHaveBeenCalled();
  });

  it("shows a running call without starting another", async () => {
    const running = { peer: { environmentId, threadId: ThreadId.make("other") } };
    appAtomRegistry.set(writable(voiceSessionAtom), running as unknown as VoiceSession);
    takeVoiceCallLink(voiceLink());
    await vi.advanceTimersByTimeAsync(0);
    expect(appAtomRegistry.get(voiceSessionAtom)).toBe(running);
    expect(spies.navigate).toHaveBeenCalledWith("VoiceCall");
  });

  it("alerts when Home never connects", async () => {
    takeVoiceCallLink(voiceLink());
    await vi.advanceTimersByTimeAsync(VOICE_CALL_LINK_WAIT_MS);
    expect(spies.navigate).not.toHaveBeenCalled();
    expect(spies.alert).toHaveBeenCalledWith("Home isn't connected", expect.any(String));
  });

  it("alerts when Home's machine has no Voice project", async () => {
    homeConnects();
    appAtomRegistry.set(settingsOn(environmentId), null);
    takeVoiceCallLink(voiceLink());
    await vi.advanceTimersByTimeAsync(VOICE_CALL_LINK_WAIT_MS);
    expect(spies.alert).toHaveBeenCalledWith("No Voice project", expect.any(String));
  });

  it("alerts that Home is offline when only the Voice project is known", async () => {
    appAtomRegistry.set(settingsOn(environmentId), settings);
    takeVoiceCallLink(voiceLink());
    await vi.advanceTimersByTimeAsync(VOICE_CALL_LINK_WAIT_MS);
    expect(spies.alert).toHaveBeenCalledWith("Home isn't connected", expect.any(String));
  });
});

describe("openVoiceCall for an agent's call", () => {
  const call = {
    callId: "call-1",
    callerName: "Fix relay",
    opener: "Hi.",
  } as unknown as VoiceSessionCall;
  const otherMachine = EnvironmentId.make("laptop");
  const caller = { environmentId: otherMachine, threadId: ThreadId.make("relay") };
  const callerShell = {
    environmentId: otherMachine,
    id: caller.threadId,
    title: "Fix **relay** `3b2dd41`",
  } as EnvironmentThreadShell;
  const laptopSettings = { environmentId: otherMachine } as VoiceModeSettings;

  it("starts a session with Home that carries Home's call, then shows it", async () => {
    homeConnects();
    await expect(openVoiceCall({ peer: home, waitMs: 1_000, call })).resolves.toBe(true);
    expect(appAtomRegistry.get(voiceSessionAtom)).toEqual({
      peer: home,
      peerName: "Fix relay",
      settings,
      call,
    });
    expect(spies.navigate).toHaveBeenCalledWith("VoiceCall");
  });

  it("talks with the calling thread on its own machine's Voice project", async () => {
    homeConnects();
    appAtomRegistry.set(writable(environmentThreadShells.threadShellsAtom), [
      homeShell,
      callerShell,
    ]);
    appAtomRegistry.set(settingsOn(otherMachine), laptopSettings);
    await expect(openVoiceCall({ peer: caller, waitMs: 1_000, call })).resolves.toBe(true);
    expect(appAtomRegistry.get(voiceSessionAtom)).toEqual({
      peer: caller,
      peerName: "Fix relay",
      settings: laptopSettings,
      call,
    });
  });

  it("calls a thread back from Recents by its id alone, named after its title", async () => {
    appAtomRegistry.set(writable(environmentThreadShells.threadShellsAtom), [callerShell]);
    appAtomRegistry.set(settingsOn(otherMachine), laptopSettings);
    await expect(openVoiceCall({ peer: caller.threadId, waitMs: 1_000 })).resolves.toBe(true);
    expect(appAtomRegistry.get(voiceSessionAtom)).toEqual({
      peer: caller,
      peerName: "Fix relay",
      settings: laptopSettings,
    });
  });

  it("refuses a calling thread whose machine has no Voice project", async () => {
    homeConnects();
    appAtomRegistry.set(writable(environmentThreadShells.threadShellsAtom), [
      homeShell,
      callerShell,
    ]);
    appAtomRegistry.set(settingsOn(otherMachine), null);
    const opened = openVoiceCall({ peer: caller, waitMs: 1_000, call });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(opened).resolves.toBe(false);
    expect(appAtomRegistry.get(voiceSessionAtom)).toBeNull();
    expect(spies.alert).toHaveBeenCalledWith("No Voice project", expect.any(String));
  });

  it("says a calling thread isn't connected rather than Home", async () => {
    const opened = openVoiceCall({ peer: caller, waitMs: 1_000, call });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(opened).resolves.toBe(false);
    expect(spies.alert).toHaveBeenCalledWith("That thread isn't connected", expect.any(String));
  });

  it("starts nothing for a call that ended while its thread was coming online", async () => {
    let wanted = true;
    const opened = openVoiceCall({ peer: home, waitMs: 1_000, call, stillWanted: () => wanted });
    wanted = false;
    homeConnects();
    await vi.advanceTimersByTimeAsync(0);
    await expect(opened).resolves.toBe(false);
    expect(appAtomRegistry.get(voiceSessionAtom)).toBeNull();
    expect(spies.navigate).not.toHaveBeenCalled();
  });

  it("raises no alert for a call that ended before its thread came online", async () => {
    let wanted = true;
    const opened = openVoiceCall({ peer: caller, waitMs: 1_000, call, stillWanted: () => wanted });
    wanted = false;
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(opened).resolves.toBe(false);
    expect(spies.alert).not.toHaveBeenCalled();
  });

  it("refuses while Amar's own session is live", async () => {
    homeConnects();
    const running = { peer: home, call: null } as unknown as VoiceSession;
    appAtomRegistry.set(writable(voiceSessionAtom), running);
    await expect(openVoiceCall({ peer: home, waitMs: 1_000, call })).resolves.toBe(false);
    expect(appAtomRegistry.get(voiceSessionAtom)).toBe(running);
    expect(spies.navigate).not.toHaveBeenCalled();
  });
});
