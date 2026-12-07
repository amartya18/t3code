import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { AgentCallId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { VoiceModeSettings } from "./voiceSettings";

const spies = vi.hoisted(() => ({ alert: vi.fn(), navigate: vi.fn() }));

vi.mock("./voiceEngine", () => ({ VOICE_SUPPORT: "available" }));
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
  const voiceSessionAtom = Atom.make<unknown>(null);
  return {
    voiceSessionAtom,
    startVoiceSession: (
      settings: unknown,
      peer: unknown,
      _view: unknown,
      call: unknown,
      muted: unknown,
    ) => appAtomRegistry.set(voiceSessionAtom, { settings, peer, call, muted }),
    isOnAgentCall: (callId: string) =>
      (appAtomRegistry.get(voiceSessionAtom) as { call?: { callId: string } } | null)?.call
        ?.callId === callId,
  };
});

const { appAtomRegistry } = await import("../../state/atom-registry");
const { userHomeAtom } = await import("../../state/home");
const { environmentThreadShells } = await import("../../state/threads");
const { voiceSettingsOnAtom } = await import("./voiceSettings");
const { voiceSessionAtom } = await import("./voiceSession");
const { VOICE_CALL_LINK_WAIT_MS, openVoiceCall, takeVoiceCallLink } =
  await import("./homeVoiceCall");

const writable = <A>(atom: unknown) => atom as Atom.Writable<A>;
const environmentId = EnvironmentId.make("env");
const home = { environmentId, threadId: ThreadId.make("home:1") };
const homeShell = { environmentId, id: home.threadId, title: "Home" } as EnvironmentThreadShell;
const settings = { environmentId } as VoiceModeSettings;

const laptop = EnvironmentId.make("laptop");
const caller = { environmentId: laptop, threadId: ThreadId.make("relay") };
const callerShell = {
  environmentId: laptop,
  id: caller.threadId,
  title: "Fix **relay** `3b2dd41`",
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
  appAtomRegistry.set(writable(userHomeAtom), { kind: "on", ...home });
  appAtomRegistry.set(writable(voiceSessionAtom), null);
  connect([]);
});

afterEach(() => {
  vi.useRealTimers();
  spies.alert.mockReset();
  spies.navigate.mockReset();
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
    { title: "No Voice project", shells: [callerShell] },
    { title: "That thread isn't connected", shells: [homeShell] },
  ])("alerts $title and reports that nothing opened", async ({ title, shells }) => {
    connect(shells, settings);
    const opened = openVoiceCall({ peer: caller, waitMs: 1_000, agentCall });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(opened).resolves.toBe(false);
    expect(appAtomRegistry.get(voiceSessionAtom)).toBeNull();
    expect(spies.alert).toHaveBeenCalledWith(title, expect.any(String));
  });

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
