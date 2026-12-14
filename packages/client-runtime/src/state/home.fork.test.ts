import { EnvironmentId, RuntimeRequestId, type ServerSettings, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import {
  createHomeChildAtoms,
  createHomesAtom,
  homeAskState,
  type HomeHost,
  homeKey,
  type HomeThreadShell,
  launchingHome,
} from "./home.ts";
import type { EnvironmentThreadStructure } from "./models.ts";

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

describe("createHomeChildAtoms", () => {
  it("counts every ask card in Main whose thread still waits, once per thread, launched or not", () => {
    const main: HomeHost = {
      environmentId: laptop,
      threadId: ThreadId.make("home:main"),
      orchestratorThreadId: ThreadId.make("home-orchestrator:main"),
    };
    const shell = (id: string, pending: string | null) =>
      ({
        environmentId: laptop,
        id: ThreadId.make(id),
        title: id,
        archivedAt: null,
        hasActionableProposedPlan: false,
        hasPendingApprovals: false,
        hasPendingUserInput: pending !== null,
        interactionMode: "default",
        pendingSubagentRequest: null,
        pendingUserInputAt: pending === null ? null : "2026-12-14T09:00:00.000Z",
        latestUserMessageAt: null,
        runtime: null,
        latestRun: null,
        updatedAt: "2026-12-14T09:00:00.000Z",
        pullRequests: [],
        source: {
          pendingRuntimeRequest: pending === null ? null : { id: RuntimeRequestId.make(pending) },
        },
      }) as HomeThreadShell;
    const ask = (threadId: string, requestId: string) => ({
      type: "notification",
      startedAt: DateTime.makeUnsafe("2026-12-14T10:00:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-14T10:00:00.000Z"),
      source: {
        kind: "home",
        notice: "ask",
        environmentId: laptop,
        threadId: ThreadId.make(threadId),
        title: threadId,
        requestId: RuntimeRequestId.make(requestId),
      },
    });
    const readsOfMain: Array<string> = [];
    const { homeChildrenAtom, homeStatusAtom } = createHomeChildAtoms({
      label: "test",
      homesAtom: Atom.make([main]),
      threadShellsAtom: Atom.make([
        shell("home:main", null),
        shell("watched", "asked"),
        shell("answered", null),
        shell("home-launched:a", "launched"),
        {
          ...shell("newer", "approval"),
          hasPendingUserInput: false,
          hasPendingApprovals: true,
          pendingUserInputAt: "2026-12-14T15:00:00.000Z",
        },
      ]),
      threadStructureAtom: (ref) =>
        Atom.make((): EnvironmentThreadStructure => {
          readsOfMain.push(ref.threadId);
          return {
            projection: {
              turnItems: [
                ask("watched", "asked"),
                ask("answered", "gone"),
                ask("home-launched:a", "launched"),
                ask("newer", "question"),
              ],
            },
          } as unknown as EnvironmentThreadStructure;
        }),
      configValueAtom: () => Atom.make(null),
      linkNamesAtom: () => Atom.make(AsyncResult.success({ links: [] })),
    });
    const registry = AtomRegistry.make();
    // The sidebar's count leaves Main's timeline unread, so it never subscribes to Main.
    expect(registry.get(homeChildrenAtom(homeKey(main))).total).toBe(1);
    expect(readsOfMain).toEqual([]);
    const children = registry.get(homeStatusAtom(homeKey(main)));
    expect(children.needsYou.map((child) => child.title).sort()).toEqual([
      "home-launched:a",
      "newer",
      "watched",
    ]);
    expect(children.total).toBe(3);
    // Its old question was answered; the thread now waits on a newer approval.
    expect(children.needsYou.find((child) => child.title === "newer")).toMatchObject({
      need: "approval",
      since: "2026-12-14T15:00:00.000Z",
    });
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
      thread: {
        latestUserMessageAt: string | null;
        latestUserAuthoredMessageAt: string | null;
        latestRunCompletedAt?: string;
      },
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
    // Its question was relayed without its request id and answered by tap, so the run went on.
    expect(prose({ ...quiet, latestRunCompletedAt: "2026-12-14T10:05:00Z" })).toBe("unknown");
    expect(prose(typed)).toBe("answered");
    // Main passing on what the user told it.
    expect(prose(sent, "2026-12-14T10:30:00Z")).toBe("answered");
    // An agent wrote and the user has said nothing since, such as the Orchestrator following up.
    expect(prose(sent)).toBe("unknown");
    // Answered, and the user then speaks in Main about a later job: it stays answered.
    expect(prose(sent, "2026-12-14T12:30:00Z")).toBe("answered");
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
