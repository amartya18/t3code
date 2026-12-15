import {
  EnvironmentId,
  OrchestrationMessageContext,
  RuntimeRequestId,
  type ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import {
  createHomeChildAtoms,
  createHomesAtom,
  formatHomeReply,
  homeAskState,
  homeAnswerControl,
  type HomeHost,
  homeKey,
  launchingHome,
  mainSentAt,
  sentHomeReply,
  withHomeReply,
} from "./home.ts";
import { type EnvironmentThreadStructure, presentThreadShell } from "./models.ts";
import { v2MessageRow, v2Projection, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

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
const decodeContext = Schema.decodeUnknownSync(OrchestrationMessageContext);

it("recovers the precise Main reply after reload without making pasted quotes navigable", () => {
  const threadId = home(laptop).threadId;
  const body = "> An ordinary quote\n\nKeep this one.";
  const source = { title: "Main", text: "42 posters\n\nReady for pickup" };
  for (const id of ["first", "second"]) {
    const target = { ...source, id };
    const text = formatHomeReply(target, body);
    const context = decodeContext(
      JSON.parse(JSON.stringify(withHomeReply(undefined, target, threadId, "sent"))),
    );
    const message = { id: "sent", context };
    expect(projectComposerContextForProvider({ text, records: context.records })).toBe(text);
    expect(sentHomeReply(message, threadId, text)).toEqual({
      id,
      quote: "> Main · 42 posters\n> \n> Ready for pickup",
      body,
    });
    expect(sentHomeReply(message, home(server).threadId, text)).toBeNull();
    expect(sentHomeReply({ id: "copy", context }, threadId, text)).toBeNull();
    expect(sentHomeReply({ id: "sent" }, threadId, text)).toBeNull();
  }
});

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
    const shell = (id: string, pendingRuntimeRequest: typeof v2ThreadShell.pendingRuntimeRequest) =>
      presentThreadShell(laptop, {
        ...v2ThreadShell,
        id: ThreadId.make(id),
        title: id,
        pendingRuntimeRequest,
        updatedAt: DateTime.makeUnsafe("2026-12-14T16:00:00.000Z"),
      });
    const question = (id: string) => ({
      id: RuntimeRequestId.make(id),
      kind: "user_input" as const,
      createdAt: DateTime.makeUnsafe("2026-12-14T09:00:00.000Z"),
    });
    const ask = (threadId: string, requestId?: string) => ({
      id: `item:${threadId}:${requestId}`,
      type: "notification",
      startedAt: DateTime.makeUnsafe("2026-12-14T10:00:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-14T10:00:00.000Z"),
      source: {
        kind: "home",
        notice: "ask",
        environmentId: laptop,
        threadId: ThreadId.make(threadId),
        title: threadId,
        text: "Which ink?",
        questions: [{ id: "color", options: [{ label: "Blue", value: "blue-ink" }] }],
        requestId: requestId === undefined ? undefined : RuntimeRequestId.make(requestId),
      },
    });
    const readsOfMain: Array<string> = [];
    const { homeChildrenAtom, homeStatusAtom, homeQuestionsAtom } = createHomeChildAtoms({
      label: "test",
      homesAtom: Atom.make([main]),
      threadShellsAtom: Atom.make([
        shell("home:main", null),
        shell("relayed", null),
        { ...shell("archived", null), archivedAt: "2026-12-14T11:00:00.000Z" },
        shell("watched", question("asked")),
        shell("answered", null),
        shell("home-launched:a", question("asked")),
        shell("newer", {
          id: RuntimeRequestId.make("approval"),
          kind: "command",
          createdAt: DateTime.makeUnsafe("2026-12-14T15:00:00.000Z"),
        }),
      ]),
      threadStructureAtom: (ref) =>
        Atom.make((): EnvironmentThreadStructure => {
          readsOfMain.push(ref.threadId);
          return {
            environmentId: laptop,
            projection: {
              turnItems: [
                ask("relayed"),
                {
                  type: "dynamic_tool",
                  toolName: "mcp__t3-code__t3_thread_send",
                  status: "completed",
                  input: { threadId: "relayed", message: "Yes" },
                  completedAt: DateTime.makeUnsafe("2026-12-14T10:15:00.000Z"),
                },
                ask("archived"),
                ask("watched", "asked"),
                { ...ask("watched", "asked"), id: "repeated-notice" },
                ask("answered", "gone"),
                ask("home-launched:a", "asked"),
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
    const open = registry.get(homeQuestionsAtom(homeKey(main)));
    expect(open.map((q) => q.itemId)).toEqual(["item:watched:asked", "item:home-launched:a:asked"]);
    const first = open[0]!.source;
    const second = open[1]!.source;
    expect(first.threadId).not.toBe(second.threadId);
    expect(homeAnswerControl(second)).toEqual({
      kind: "question",
      requestId: "asked",
      questionId: "color",
      options: [{ label: "Blue", value: "blue-ink" }],
    });
    expect(
      homeAnswerControl({ ...second, questions: [{ id: "address", options: [] }] }),
    ).toMatchObject({ kind: "question", questionId: "address", options: [] });
    expect(homeAnswerControl({ ...second, questions: undefined })).toBeNull();
    expect(
      homeAnswerControl({
        ...second,
        questions: [
          { id: "a", options: [] },
          { id: "b", options: [] },
        ],
      }),
    ).toBeNull();
    expect(homeAnswerControl({ ...second, questions: undefined, requestId: undefined })).toEqual({
      kind: "message",
    });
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
      requestCardStatus,
    });

  it("is open while the shell names the request, or its own card still waits", () => {
    expect(state({ pendingRequestId: asked, latestUserMessageAt: null })).toBe("open");
    expect(state({ pendingRequestId: later, latestUserMessageAt: null }, "waiting")).toBe("open");
    expect(state(null, "waiting")).toBe("open");
  });

  it("distinguishes answered requests from requests closed without an answer", () => {
    expect(state({ pendingRequestId: later, latestUserMessageAt: null }, "completed")).toBe(
      "answered",
    );
    expect(state(null, "cancelled")).toBe("closed");
    expect(state(null, "failed")).toBe("closed");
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
      },
      main: EnvironmentThreadStructure | null = null,
    ) =>
      homeAskState({
        requestId: undefined,
        noticeAt: "2026-12-14T10:00:00Z",
        shell: { pendingRequestId: null, ...thread },
        mainSentAt: mainSentAt(main, { environmentId: laptop, threadId: ThreadId.make("worker") }),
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
    const sent = { latestUserMessageAt: "2026-12-14T10:15:00Z", latestUserAuthoredMessageAt: null };
    const relay = {
      ...v2MessageRow("send", 1).item,
      providerThreadId: null,
      type: "dynamic_tool" as const,
      toolName: "t3-code.t3_thread_send",
      input: { threadId: "worker", environmentId: laptop, message: "Yes" },
      completedAt: DateTime.makeUnsafe("2026-12-14T10:15:00Z"),
    };
    const later = {
      ...v2MessageRow("Another job", 2).item,
      startedAt: DateTime.makeUnsafe("2026-12-14T10:30:00Z"),
    };
    const timeline = (...turnItems: EnvironmentThreadStructure["projection"]["turnItems"]) => ({
      environmentId: laptop,
      projection: { ...v2Projection, turnItems },
    });
    expect(prose(quiet)).toBe("open");
    expect(prose(quiet, timeline(later))).toBe("open");
    expect(prose(typed)).toBe("answered");
    expect(prose(sent, timeline(later))).toBe("unknown");
    expect(prose(sent, timeline(relay, later))).toBe("answered");
    expect(prose(sent, timeline({ ...relay, status: "failed" }))).toBe("unknown");
    expect(prose(sent, timeline({ ...relay, output: { isError: true } }))).toBe("unknown");
    expect(
      prose(sent, timeline({ ...relay, completedAt: DateTime.makeUnsafe("2026-12-14T09:00:00Z") })),
    ).toBe("unknown");
    expect(
      prose(sent, timeline({ ...relay, input: { ...relay.input, environmentId: linked } })),
    ).toBe("unknown");
    // Archived, removed, or on a machine this client is not connected to.
    expect(
      homeAskState({
        requestId: undefined,
        noticeAt: "2026-12-14T10:00:00Z",
        shell: null,
        requestCardStatus: null,
      }),
    ).toBe("unknown");
  });
});
