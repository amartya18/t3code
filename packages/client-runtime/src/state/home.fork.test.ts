import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  EnvironmentId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import {
  createHomeChildAtoms,
  createHomesAtom,
  formatHomeReply,
  homeAskState,
  homePlainAnswerTarget,
  homeRequestResult,
  homeReplyAtom,
  isHomeMainAssistantVisible,
  homeAnswerControl,
  type HomeHost,
  homeKey,
  homeSetupInput,
  launchingHome,
  legacyHomeReplies,
  mainSentAt,
  sentHomeReply,
  withHomeReply,
} from "./home.ts";
import { type EnvironmentThreadStructure, presentThreadShell } from "./models.ts";
import { mergeOlderHistoryIntoProjection } from "./threadHistoryMerge.ts";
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

it("defaults a new Orchestrator to the Home pick only on a capable host", () => {
  const config = { settings: DEFAULT_SERVER_SETTINGS, homeOrchestratorSetup: true };
  const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "custom" };
  expect(homeSetupInput(config, modelSelection, undefined)).toEqual({
    modelSelection,
    orchestratorModelSelection: modelSelection,
  });
  expect(homeSetupInput(config, modelSelection, null)?.orchestratorModelSelection).toBeNull();
  expect(homeSetupInput({ settings: config.settings }, modelSelection, undefined)).toEqual({
    modelSelection,
  });
  const parked = { ...config.settings.home, parkedThreadId: home(laptop).threadId };
  expect(
    homeSetupInput({ ...config, settings: { ...config.settings, home: parked } }, null, undefined),
  ).toEqual({ modelSelection: null });
});

it("replaces Working with the settled Main answer without flashing a completed item first", () => {
  const runId = RunId.make("proof");
  const active = { runId, status: "running" } as const;
  const settled = { runId, status: "completed" } as const;
  const source = v2MessageRow("Proof ready", 1).item;
  if (source.type !== "user_message") throw new Error("Expected a message");
  const answer = { ...source, runId, type: "assistant_message", streaming: false } as const;
  const final = { ...answer, phase: "final_answer" } as const;
  const progress = { ...answer, phase: "commentary" } as const;

  expect(isHomeMainAssistantVisible(progress, progress, active)).toBe(false);
  expect(isHomeMainAssistantVisible(final, final, active)).toBe(false);
  expect(isHomeMainAssistantVisible(answer, answer, active)).toBe(false);
  expect(isHomeMainAssistantVisible(progress, progress, settled)).toBe(false);
  expect(isHomeMainAssistantVisible(final, final, settled)).toBe(true);
  const silent = { runId, text: "" };
  const image = { ...silent, attachments: [{ id: "proof" }] };
  expect(isHomeMainAssistantVisible(silent, final, settled)).toBe(false);
  expect(isHomeMainAssistantVisible(image, final, active)).toBe(false);
  expect(isHomeMainAssistantVisible(image, final, settled)).toBe(true);
  expect(isHomeMainAssistantVisible(answer, answer, { runId, status: "failed" })).toBe(true);
  expect(isHomeMainAssistantVisible(answer, answer, { ...active, runId: RunId.make("next") })).toBe(
    true,
  );
  expect(
    isHomeMainAssistantVisible(
      answer,
      { ...answer, phase: "partial_answer" },
      { runId, status: "interrupted" },
    ),
  ).toBe(true);
  expect(isHomeMainAssistantVisible(answer, { ...answer, delivery: "async" }, active)).toBe(true);
});

it("recovers the precise Main reply after reload without making pasted quotes navigable", () => {
  const threadId = home(laptop).threadId;
  const body = "> An ordinary quote\n\nKeep this one.";
  const text = "42 posters\n\nReady for pickup";
  const linked = { ...paperNotice("Paper", 1).item.source, title: "Fix foo_bar [wip]" };
  for (const [id, source] of [
    ["first", { title: "Main", text }],
    ["second", { title: linked.title, source: linked, text }],
  ] as const) {
    const target = { ...source, id };
    const sent = formatHomeReply(target, body);
    const context = decodeContext(
      JSON.parse(JSON.stringify(withHomeReply(undefined, target, threadId, "sent"))),
    );
    const message = { id: "sent", context };
    expect(projectComposerContextForProvider({ text: sent, records: context.records })).toBe(sent);
    expect(sentHomeReply(message, threadId, sent)).toEqual({
      id,
      title: source.title,
      quote: text,
      collapsedQuote: "42 posters\nReady for pickup",
      body,
    });
    expect(sentHomeReply(message, home(server).threadId, sent)).toBeNull();
    expect(sentHomeReply({ id: "copy", context }, threadId, sent)).toBeNull();
    expect(sentHomeReply({ id: "sent" }, threadId, sent)).toBeNull();
  }
});

function paperNotice(title: string, ordinal: number) {
  const row = v2MessageRow(title, ordinal);
  return {
    ...row,
    item: {
      ...row.item,
      providerThreadId: null,
      type: "notification" as const,
      outcome: "updated" as const,
      summary: "Which finish?",
      source: {
        kind: "home" as const,
        notice: "ask" as const,
        title,
        environmentId: laptop,
        threadId: ThreadId.make(title),
        requestId: RuntimeRequestId.make("shared"),
      },
    },
  };
}

it("keeps the linked result without repeating it as a spoken final answer", () => {
  const runId = RunId.make("handoff");
  const notice = paperNotice("Studio", 1).item;
  const result = {
    ...notice,
    runId,
    source: { ...notice.source, notice: "result", text: "sunset summer piano" },
  } as const;
  const source = v2MessageRow("Sunset, summer, piano.", 2).item;
  if (source.type !== "user_message") throw new Error("Expected a message");
  const final = {
    ...source,
    runId,
    type: "assistant_message",
    phase: "final_answer",
    streaming: false,
  } as const;
  const visible = (text: string) =>
    isHomeMainAssistantVisible({ ...final, text }, { ...final, text }, null, result);
  expect(visible(result.source.text)).toBe(false);
  expect(visible(final.text)).toBe(false);
  expect(visible("Sunset, summer, piano. [Listen](https://example.org)")).toBe(true);
  expect(visible("Sunset, piano, summer.")).toBe(true);
  expect(isHomeMainAssistantVisible(final, final, null, { ...notice, runId })).toBe(true);
  expect(
    isHomeMainAssistantVisible(final, final, null, { ...result, runId: RunId.make("other") }),
  ).toBe(true);
  expect(isHomeMainAssistantVisible(final, { ...final, ordinal: 4 }, null, result)).toBe(true);
  expect(isHomeMainAssistantVisible(final, { ...final, delivery: "async" }, null, result)).toBe(
    true,
  );
  expect(isHomeMainAssistantVisible({ ...final, attachments: [{}] }, final, null, result)).toBe(
    true,
  );
});

it("recovers old Main quotes only for a unique earlier card with its exact local link and text", () => {
  const card = paperNotice("Paper", 1).item;
  const text = "> [Paper](t3-thread://v2/laptop/Paper) · Which finish?\n\nWhy?";
  const message = v2MessageRow(text, 3).item;
  if (message.type !== "user_message") throw new Error("Expected user message");
  const resolve = (...cards: (typeof card)[]) =>
    legacyHomeReplies({
      environmentId: laptop,
      projection: { ...v2Projection, turnItems: [message, ...cards] },
    }).get(message.messageId);
  const duplicate = { ...card, id: paperNotice("other", 2).item.id };
  expect(resolve(card, { ...duplicate, ordinal: 4 })).toBe(card.id);
  expect(resolve(card, { ...duplicate, ordinal: 2 })).toBeUndefined();
  expect(resolve({ ...card, ordinal: 4 })).toBeUndefined();
  expect(resolve({ ...card, summary: "Which finish? Extra" })).toBeUndefined();
  expect(resolve({ ...card, source: { ...card.source, environmentId: linked } })).toBeUndefined();
  expect(sentHomeReply({ id: message.messageId }, card.threadId, text, resolve(card))).toEqual({
    id: card.id,
    title: "Paper",
    quote: "Which finish?",
    collapsedQuote: "Which finish?",
    body: "Why?",
  });
});

it("keeps Main question numbers across a partial snapshot, paging, arrivals and resolution", () => {
  const main = home(laptop);
  const first = paperNotice("First", 1);
  const recent = paperNotice("Recent", 3);
  const arrival = paperNotice("New", 4);
  const duplicate = { ...paperNotice("Again", 2).item, source: first.item.source };
  const projection = {
    ...v2Projection,
    visibleTurnItems: [recent],
    turnItems: [recent.item, duplicate, first.item],
  };
  const structure = Atom.make<EnvironmentThreadStructure>({ environmentId: laptop, projection });
  const shells = Atom.make(
    [first, recent, arrival].map(({ item }) =>
      presentThreadShell(laptop, {
        ...v2ThreadShell,
        id: item.source.threadId,
        pendingRuntimeRequest: {
          id: item.source.requestId,
          kind: "user_input",
          createdAt: v2ThreadShell.createdAt,
        },
      }),
    ),
  );
  const registry = AtomRegistry.make();
  const { homeQuestionsAtom } = createHomeChildAtoms({
    label: "test",
    homesAtom: Atom.make([main]),
    threadShellsAtom: shells,
    threadStructureAtom: () => structure,
    configValueAtom: () => Atom.make(null),
    linkNamesAtom: () => Atom.make(AsyncResult.success({ links: [] })),
  });
  const ids = () => registry.get(homeQuestionsAtom(homeKey(main))).map((q) => q.itemId);
  expect(ids()).toEqual(["First", "Recent"]);
  const loaded = mergeOlderHistoryIntoProjection(projection, [first]);
  expect(loaded.visibleTurnItems.map((entry) => entry.sourceItemId)).toEqual(["First", "Recent"]);
  registry.set(structure, { environmentId: laptop, projection: loaded });
  expect(ids()).toEqual(["First", "Recent"]);
  registry.set(structure, {
    environmentId: laptop,
    projection: { ...loaded, turnItems: [...loaded.turnItems, arrival.item] },
  });
  expect(ids()).toEqual(["First", "Recent", "New"]);
  registry.set(
    shells,
    registry.get(shells).map((shell) =>
      shell.id === first.item.source.threadId
        ? presentThreadShell(laptop, {
            ...v2ThreadShell,
            id: shell.id,
            pendingRuntimeRequest: null,
          })
        : shell,
    ),
  );
  expect(ids()).toEqual(["Recent", "New"]);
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
      id: `item:${threadId}:${requestId ?? "plain"}`,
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
        questions:
          requestId === undefined
            ? undefined
            : [{ id: "color", options: [{ label: "Blue", value: "blue-ink" }] }],
        requestId: requestId === undefined ? undefined : RuntimeRequestId.make(requestId),
      },
    });
    const readsOfMain: Array<string> = [];
    const shells = Atom.make([
      shell("home:main", null),
      shell("relayed", null),
      { ...shell("dropped", null), settledOverride: "settled" as const },
      { ...shell("archived", null), archivedAt: "2026-12-14T11:00:00.000Z" },
      shell("watched", question("asked")),
      shell("answered", null),
      shell("home-launched:a", question("asked")),
      shell("newer", {
        id: RuntimeRequestId.make("approval"),
        kind: "command",
        createdAt: DateTime.makeUnsafe("2026-12-14T15:00:00.000Z"),
      }),
    ]);
    const homesAtom = Atom.make([main]);
    const atoms = createHomeChildAtoms({
      label: "test",
      homesAtom,
      threadShellsAtom: shells,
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
                ask("home-launched:ignored"),
                ask("dropped"),
              ],
            },
          } as unknown as EnvironmentThreadStructure;
        }),
      configValueAtom: () => Atom.make(null),
      linkNamesAtom: () => Atom.make(AsyncResult.success({ links: [] })),
    });
    const { homeChildrenAtom, homeStatusAtom, homeQuestionsAtom, homeWorkerQuestionAtom } = atoms;
    const registry = AtomRegistry.make();
    expect(registry.get(homeChildrenAtom(homeKey(main))).total).toBe(1);
    expect(readsOfMain).toEqual([]);
    const prose = shell("home-launched:ignored", null);
    registry.set(shells, [...registry.get(shells), prose]);
    const workerKey = homeKey({ environmentId: laptop, threadId: prose.id });
    expect(registry.get(homeWorkerQuestionAtom(workerKey))).toBe(true);
    expect(
      registry.get(homeWorkerQuestionAtom(homeKey({ environmentId: server, threadId: prose.id }))),
    ).toBe(false);
    const children = registry.get(homeStatusAtom(homeKey(main)));
    expect(registry.get(homeChildrenAtom(homeKey(main)))).toEqual(children);
    expect(children.needsYou.map((child) => child.title).sort()).toEqual([
      "home-launched:a",
      "home-launched:ignored",
      "newer",
      "watched",
    ]);
    expect(children.total).toBe(4);
    const open = registry.get(homeQuestionsAtom(homeKey(main)));
    expect(open.map((q) => q.itemId)).toEqual([
      "item:watched:asked",
      "item:home-launched:a:asked",
      "item:home-launched:ignored:plain",
    ]);
    registry.set(homesAtom, [{ ...main, orchestratorThreadId: null }]);
    expect(registry.get(homeWorkerQuestionAtom(workerKey))).toBe(true);
    expect(registry.get(homeStatusAtom(homeKey(main)))).toEqual(children);
    registry.set(
      shells,
      registry
        .get(shells)
        .map((row) => (row === prose ? { ...row, settledOverride: "settled" as const } : row)),
    );
    expect(registry.get(homeWorkerQuestionAtom(workerKey))).toBe(false);
    expect(registry.get(homeQuestionsAtom(homeKey(main))).map((q) => q.itemId)).toEqual([
      "item:watched:asked",
      "item:home-launched:a:asked",
    ]);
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

describe("answers on Main question cards", () => {
  const row = v2MessageRow("turn-item:paper", 1).item;
  const requestId = RuntimeRequestId.make("shared");
  const question = {
    id: "finish",
    header: "Finish",
    question: "Which finish?",
    options: [{ label: "Matte", value: "matte-id", description: "Plain" }],
  };
  const item = {
    ...row,
    providerThreadId: null,
    type: "user_input_request" as const,
    requestId,
    questions: [question],
    questionAnswer: { requestId, answers: { finish: "matte-id" }, attachmentsByQuestionId: {} },
  };
  const source = {
    kind: "home",
    notice: "ask",
    environmentId: laptop,
    threadId: row.threadId,
    title: "Paper",
    requestId,
    requestItemId: row.id,
    questions: [question],
  } as const;

  it("recovers only the completed worker card's own answer and displays its option label", () => {
    expect(homeRequestResult(source, item)?.answer).toBe("Matte");
    expect(homeRequestResult(source, { ...item, threadId: ThreadId.make("other") })).toBeNull();
    expect(
      homeRequestResult(source, { ...item, id: v2MessageRow("another item", 2).item.id }),
    ).toBeNull();
    expect(
      homeRequestResult(source, {
        ...item,
        questionAnswer: { ...item.questionAnswer, requestId: "other" },
      })?.answer,
    ).toBeUndefined();
    expect(
      homeRequestResult(source, {
        ...item,
        questionAnswer: { ...item.questionAnswer, answers: { other: "No" } },
      })?.answer,
    ).toBeUndefined();
    for (const status of ["failed", "cancelled", "waiting"] as const) {
      expect(homeRequestResult(source, { ...item, status })).toEqual({ status });
    }
  });

  it("shows a matching approval decision without turning it into a quoted answer", () => {
    const approval = { ...source, approval: true, questions: undefined };
    const card = {
      ...row,
      providerThreadId: null,
      type: "approval_request" as const,
      requestKind: "command" as const,
      requestId,
      status: "cancelled" as const,
      approvalDecision: "declined" as const,
    };
    expect(homeRequestResult(approval, card)).toEqual({
      status: "cancelled",
      approvalDecision: "declined",
    });
    expect(homeRequestResult(source, card)).toEqual({ status: "cancelled" });
    expect(
      homeRequestResult(approval, { ...card, requestId: RuntimeRequestId.make("other") }),
    ).toBeNull();
  });

  it("shows only a secure request's status, never an answer", () => {
    const secure = {
      ...row,
      providerThreadId: null,
      type: "secret_request" as const,
      delivery: "file" as const,
      secretStatus: "saved" as const,
      label: "Access",
      reason: "Sign in",
    };
    expect(
      homeRequestResult({ ...source, requestId: RuntimeRequestId.make(row.id) }, secure),
    ).toEqual({
      status: "completed",
    });
    expect(homeRequestResult(source, secure)).toBeNull();
  });

  it("recovers the exact plain answer in a fresh Main reply even when questions repeat", () => {
    const key = homeKey(home(laptop));
    const plain = {
      kind: "home",
      notice: "ask",
      environmentId: linked,
      threadId: row.threadId,
      title: "Paper",
    } as const;
    const target = { id: "card:1", title: plain.title, source: plain, text: "Which finish?" };
    const sent = homePlainAnswerTarget(key, target)!;
    const text = "- Matte\n  - Both sides\n- Recycled stock";
    const message = v2MessageRow(text, 2).item;
    if (message.type !== "user_message") throw new Error("Expected user message");
    const saved = {
      ...message,
      messageId: sent.messageId,
      id: TurnItemId.make(`turn-item:message:${encodeURIComponent(sent.messageId)}`),
    };
    const registry = AtomRegistry.make();
    const { homeComposerReplyAtom } = createHomeChildAtoms({
      label: "test",
      homesAtom: Atom.make([home(laptop)]),
      threadShellsAtom: Atom.make([presentThreadShell(linked, v2ThreadShell)]),
      threadStructureAtom: () => Atom.make(null),
      configValueAtom: () => Atom.make(null),
      linkNamesAtom: () => Atom.make(AsyncResult.success({ links: [] })),
      turnItem: ({ environmentId, input }) => {
        expect(environmentId).toBe(linked);
        expect(input.threadId).toBe(plain.threadId);
        return Atom.make(AsyncResult.success({ item: input.itemId === saved.id ? saved : null }));
      },
    });
    const active = homeComposerReplyAtom(key);
    registry.set(homeReplyAtom(key), { ...target, id: "card:2" });
    expect(registry.get(active)?.answer).toBeUndefined();
    registry.set(homeReplyAtom(key), target);
    expect(registry.get(active)?.answer).toBe(text);
    expect(homeRequestResult(plain, message, sent)).toBeNull();
    expect(
      homeRequestResult(plain, { ...saved, threadId: ThreadId.make("other") }, sent),
    ).toBeNull();
    expect(homeRequestResult(plain, { ...saved, messageId: message.messageId }, sent)).toBeNull();
    expect(homePlainAnswerTarget(key, { ...target, source })).toBeNull();
  });

  it("includes an answer received mid-draft in the Main follow-up without changing its target", () => {
    const key = homeKey(home(laptop));
    const registry = AtomRegistry.make();
    const shell = (pending: boolean) =>
      presentThreadShell(laptop, {
        ...v2ThreadShell,
        pendingRuntimeRequest: pending
          ? { id: requestId, kind: "user_input", createdAt: v2ThreadShell.createdAt }
          : null,
      });
    const shells = Atom.make([shell(true)]);
    const { homeComposerReplyAtom } = createHomeChildAtoms({
      label: "test",
      homesAtom: Atom.make([home(laptop)]),
      threadShellsAtom: shells,
      threadStructureAtom: () => Atom.make(null),
      configValueAtom: () => Atom.make(null),
      linkNamesAtom: () => Atom.make(AsyncResult.success({ links: [] })),
      turnItem: ({ environmentId, input }) => {
        expect([environmentId, input.threadId, input.itemId]).toEqual([
          laptop,
          source.threadId,
          row.id,
        ]);
        return Atom.make(
          AsyncResult.success({
            item: {
              ...item,
              questionAnswer: {
                ...item.questionAnswer,
                answers: { finish: "Uncoated\nBoth sides" },
              },
            },
          }),
        );
      },
    });
    const target = { id: "card", title: source.title, source, text: question.question };
    registry.set(homeReplyAtom(key), target);
    const active = homeComposerReplyAtom(key);
    expect(registry.get(active)).toEqual(target);
    registry.set(shells, [shell(false)]);
    expect(formatHomeReply(registry.get(active)!, "Why?")).toBe(
      `> [Paper](t3-thread://v2/laptop/${source.threadId}) · Which finish?\n> Uncoated\n> Both sides\n\nWhy?`,
    );
    expect(registry.get(homeReplyAtom(key))).toBe(target);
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
      shell: shell && { ...shell, settledOverride: null },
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
        settledOverride?: "settled";
      },
      main: EnvironmentThreadStructure | null = null,
    ) =>
      homeAskState({
        requestId: undefined,
        noticeAt: "2026-12-14T10:00:00Z",
        shell: { pendingRequestId: null, settledOverride: null, ...thread },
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
    expect(prose({ ...quiet, settledOverride: "settled" })).toBe("closed");
    expect(prose(quiet, timeline(later))).toBe("open");
    expect(prose(typed)).toBe("answered");
    expect(prose({ ...typed, settledOverride: "settled" })).toBe("answered");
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
