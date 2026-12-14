import { EnvironmentId, RuntimeRequestId, type ServerSettings, ThreadId } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { createHomesAtom, homeAskState, type HomeHost, launchingHome } from "./home.ts";

const laptop = EnvironmentId.make("laptop");
const server = EnvironmentId.make("server");
const linked = EnvironmentId.make("linked");
const unknown = EnvironmentId.make("unknown");

const home = (environmentId: EnvironmentId): HomeHost => ({
  environmentId,
  threadId: ThreadId.make(`home:${environmentId}`),
  orchestratorThreadId: null,
});

const noLinks = () => new Set<EnvironmentId>();

describe("launchingHome", () => {
  it("gives every launched thread to the only Home, without reading links", () => {
    const only = home(laptop);
    const linkedFrom = () => {
      throw new Error("read links with one Home");
    };
    expect(launchingHome(unknown, [only], linkedFrom)).toBe(only);
  });

  it("prefers the Home on the thread's own environment", () => {
    const homes = [home(laptop), home(server)];
    const allLinked = () => new Set([laptop, server]);
    expect(launchingHome(server, homes, allLinked)).toBe(homes[1]);
  });

  it("falls back to a Home whose environment links to the thread's environment", () => {
    const homes = [home(laptop), home(server)];
    const linkedFrom = (environmentId: EnvironmentId) =>
      new Set(environmentId === server ? [linked] : []);
    expect(launchingHome(linked, homes, linkedFrom)).toBe(homes[1]);
  });

  it("shows a thread no Home watches under no Home", () => {
    expect(launchingHome(unknown, [home(laptop), home(server)], noLinks)).toBeNull();
  });
});

describe("createHomesAtom", () => {
  const settingsWithHome = (environmentId: EnvironmentId) =>
    Atom.make({
      home: { threadId: home(environmentId).threadId, orchestratorThreadId: null },
    } as ServerSettings);
  const catalog = (ids: ReadonlyArray<EnvironmentId>): EnvironmentCatalogState => ({
    isReady: true,
    entries: new Map(ids.map((id) => [id, { enabled: true } as ConnectionCatalogEntry])),
  });

  it("lists every environment's Home with the primary environment's first", () => {
    const homesAtom = createHomesAtom({
      catalogValueAtom: Atom.make(catalog([server, laptop])),
      settingsValueAtom: settingsWithHome,
      primaryEnvironmentIdAtom: Atom.make<EnvironmentId | null>(laptop),
    });
    const homes = AtomRegistry.make().get(homesAtom);
    expect(homes.map((host) => host.environmentId)).toEqual([laptop, server]);
  });
});

describe("homeAskState", () => {
  const asked = RuntimeRequestId.make("asked");
  const later = RuntimeRequestId.make("later");
  const state = (
    shell: { pendingRequestId: RuntimeRequestId | null; latestUserMessageAt: string | null } | null,
    requestCardStatus: Parameters<typeof homeAskState>[0]["requestCardStatus"] = null,
  ) =>
    homeAskState({
      requestId: asked,
      noticeAt: "2026-12-14T10:00:00Z",
      shell,
      mainSpokeAt: null,
      requestCardStatus,
    });

  it("is open while the shell names the request, or its own card still waits", () => {
    expect(state({ pendingRequestId: asked, latestUserMessageAt: null })).toBe("open");
    expect(state({ pendingRequestId: later, latestUserMessageAt: null }, "waiting")).toBe("open");
    expect(state(null, "waiting")).toBe("open");
  });

  it("is answered once its card is done, whatever else the thread waits on", () => {
    expect(state({ pendingRequestId: later, latestUserMessageAt: null }, "completed")).toBe(
      "answered",
    );
    expect(state(null, "cancelled")).toBe("answered");
  });

  it("is unknown, neither open nor answered, when neither the shell nor its card says", () => {
    expect(state({ pendingRequestId: later, latestUserMessageAt: null })).toBe("unknown");
    expect(state({ pendingRequestId: null, latestUserMessageAt: null })).toBe("unknown");
    // A linked machine's ask: no shell here and no card to read.
    expect(state(null)).toBe("unknown");
  });

  it("judges a question in a reply by who wrote to its thread since the notice", () => {
    const prose = (
      thread: { latestUserMessageAt: string | null; latestUserAuthoredMessageAt: string | null },
      mainSpokeAt: string | null = null,
    ) =>
      homeAskState({
        requestId: undefined,
        noticeAt: "2026-12-14T10:00:00Z",
        shell: { pendingRequestId: null, ...thread },
        mainSpokeAt,
        requestCardStatus: null,
      });
    const quiet = {
      latestUserMessageAt: "2026-12-14T09:00:00Z",
      latestUserAuthoredMessageAt: null,
    };
    const typed = {
      latestUserMessageAt: "2026-12-14T11:00:00Z",
      latestUserAuthoredMessageAt: "2026-12-14T11:00:00Z",
    };
    const sent = { latestUserMessageAt: "2026-12-14T11:00:00Z", latestUserAuthoredMessageAt: null };
    expect(prose(quiet)).toBe("open");
    expect(prose(quiet, "2026-12-14T10:30:00Z")).toBe("open");
    expect(prose(typed)).toBe("answered");
    // Main passing on what the user told it.
    expect(prose(sent, "2026-12-14T10:30:00Z")).toBe("answered");
    // An agent wrote and the user has said nothing since, such as the Orchestrator following up.
    expect(prose(sent)).toBe("unknown");
    // The user spoke in Main only after that follow-up, about something else.
    expect(prose(sent, "2026-12-14T11:30:00Z")).toBe("unknown");
    // Archived, removed, or on a machine this client is not connected to.
    expect(
      homeAskState({
        requestId: undefined,
        noticeAt: "2026-12-14T10:00:00Z",
        shell: null,
        mainSpokeAt: null,
        requestCardStatus: null,
      }),
    ).toBe("unknown");
  });
});
