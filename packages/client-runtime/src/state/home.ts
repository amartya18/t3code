import {
  CommandId,
  EnvironmentId,
  MessageId,
  type RunId,
  TurnItemId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type HomeEnableInput,
  isHomeLaunchedThreadId,
  isHomeOrchestratorThreadId,
} from "@t3tools/contracts/home";
import { type HomeNoticeNotificationSource } from "@t3tools/contracts/homeNotice.fork";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2GetTurnItemInput,
  type OrchestrationV2GetTurnItemResult,
  type OrchestrationV2RunStatus,
  type OrchestrationV2TurnItem,
  type OrchestrationV2TurnItemStatus,
} from "@t3tools/contracts/orchestrationV2";
import { type PeerLinkName } from "@t3tools/contracts/peerLink";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ServerConfig } from "@t3tools/contracts/server";
import { type ServerSettings } from "@t3tools/contracts/settings";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { getQuestionAnswerText } from "@t3tools/shared/questionAnswers";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { parseScopedThreadKey, scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import { offersLinkedEnvironments } from "../linkRequest.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import {
  EMPTY_HOME_CHILDREN,
  type HomeChildShell,
  type HomeOpenAsk,
  homeChildAttention,
  isHomeChild,
  sameHomeChildren,
  selectHomeChildren,
} from "./homeChildren.ts";
import type { EnvironmentThreadStructure } from "./models.ts";
import { createAtomCommandScheduler, createEnvironmentRpcCommand } from "./runtime.ts";

/** Turns Home on, off, or fresh on the environment that hosts it, and its Orchestrator on or off. */
export function createHomeEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const serialPerEnvironment = {
    mode: "serial" as const,
    key: ({ environmentId }: { environmentId: string }) => environmentId,
  };
  return {
    enable: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:home:enable",
      tag: WS_METHODS.homeEnable,
      scheduler,
      concurrency: serialPerEnvironment,
    }),
    disable: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:home:disable",
      tag: WS_METHODS.homeDisable,
      scheduler,
      concurrency: serialPerEnvironment,
    }),
    startFresh: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:home:start-fresh",
      tag: WS_METHODS.homeStartFresh,
      scheduler,
      concurrency: serialPerEnvironment,
    }),
    setOrchestrator: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:home:set-orchestrator",
      tag: WS_METHODS.homeSetOrchestrator,
      scheduler,
      concurrency: serialPerEnvironment,
    }),
  };
}

export function homeSetupInput(
  config: Pick<ServerConfig, "homeOrchestratorSetup" | "settings">,
  modelSelection: ModelSelection | null,
  orchestrator: ModelSelection | null | undefined,
): HomeEnableInput | null {
  if (config.homeOrchestratorSetup && config.settings.home.parkedThreadId !== null) {
    return { modelSelection: null };
  }
  if (modelSelection === null) return null;
  if (!config.homeOrchestratorSetup) return { modelSelection };
  return {
    modelSelection,
    orchestratorModelSelection: orchestrator === undefined ? modelSelection : orchestrator,
  };
}

export interface HomeHost {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly orchestratorThreadId: ThreadId | null;
}

const sameHomes = (left: ReadonlyArray<HomeHost>, right: ReadonlyArray<HomeHost>) =>
  left.length === right.length &&
  left.every(
    (home, index) =>
      home.environmentId === right[index]!.environmentId &&
      home.threadId === right[index]!.threadId &&
      home.orchestratorThreadId === right[index]!.orchestratorThreadId,
  );

export function createHomesAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly settingsValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerSettings | null>;
  readonly primaryEnvironmentIdAtom?: Atom.Atom<EnvironmentId | null>;
}) {
  let previous: ReadonlyArray<HomeHost> = [];
  return Atom.make((get) => {
    const primary =
      input.primaryEnvironmentIdAtom === undefined ? null : get(input.primaryEnvironmentIdAtom);
    const next: Array<HomeHost> = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      const settings = get(input.settingsValueAtom(environmentId))?.home;
      if (settings === undefined || settings.threadId === null) continue;
      const home = {
        environmentId,
        threadId: settings.threadId,
        orchestratorThreadId: settings.orchestratorThreadId,
      };
      if (environmentId === primary) next.unshift(home);
      else next.push(home);
    }
    if (!sameHomes(previous, next)) previous = next;
    return previous;
  }).pipe(Atom.withLabel("environment-data:home:homes"));
}

export function homeEnvironments<
  T extends EnvironmentPresentation & { readonly environmentId: EnvironmentId },
>(environments: ReadonlyArray<T>, homes: ReadonlyArray<HomeHost>) {
  return environments.filter(
    (environment) =>
      homes.some((home) => home.environmentId === environment.environmentId) ||
      (environment.connection.phase === "connected" &&
        environment.serverConfig?.homeWorkspaceRoot !== undefined),
  );
}

export function withoutHomeThreads<
  T extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(
  threads: readonly T[],
  homes: ReadonlyArray<Pick<HomeHost, "environmentId" | "threadId">>,
): readonly T[] {
  return threads.filter(
    (thread) =>
      !isHomeOrchestratorThreadId(thread.id) &&
      !homes.some(
        (home) => thread.id === home.threadId && thread.environmentId === home.environmentId,
      ),
  );
}

export function launchingHome(
  environmentId: EnvironmentId,
  homes: ReadonlyArray<HomeHost>,
  linkedFrom: (homeEnvironmentId: EnvironmentId) => ReadonlySet<EnvironmentId>,
): HomeHost | null {
  if (homes.length === 1) return homes[0]!;
  return (
    homes.find((home) => home.environmentId === environmentId) ??
    homes.find((home) => linkedFrom(home.environmentId).has(environmentId)) ??
    null
  );
}

const NO_LINKS: ReadonlySet<EnvironmentId> = new Set();

/** Main: Home's thread while an Orchestrator runs behind it. */
export const isHomeMain = (home: ServerSettings["home"], threadId: ThreadId | undefined) =>
  home.orchestratorThreadId !== null && home.threadId === threadId;

const ACTIVE_RUN_STATUSES: ReadonlySet<OrchestrationV2RunStatus> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

function repeatsHomeResult(
  previous: OrchestrationV2TurnItem | undefined,
  answer: Extract<OrchestrationV2TurnItem, { type: "assistant_message" }>,
  text: string,
) {
  if (
    previous?.type !== "notification" ||
    previous.source.kind !== "home" ||
    previous.source.notice !== "result" ||
    previous.runId === null ||
    previous.runId !== answer.runId ||
    previous.threadId !== answer.threadId ||
    previous.ordinal + 1 !== answer.ordinal
  )
    return false;

  const result = previous.source.text?.trim();
  if (result === text) return /^[\p{L}\p{M}\p{N} ,!'’?-]+\.?$/u.test(text);
  return (
    /^\p{Lu}?\p{Ll}+(?:, \p{Lu}?\p{Ll}+)+\.?$/u.test(text) &&
    text.toLowerCase().replaceAll(", ", " ").replace(/\.$/, "") === result
  );
}

export function isHomeMainAssistantVisible(
  message: {
    readonly runId: RunId | null;
    readonly text: string;
    readonly attachments?: ReadonlyArray<unknown> | undefined;
  },
  item: OrchestrationV2TurnItem | undefined,
  latestRun: { readonly runId: RunId; readonly status: OrchestrationV2RunStatus } | null,
  previous?: OrchestrationV2TurnItem,
): boolean {
  if (!message.attachments?.length && !message.text.trim()) return false;
  const assistant = item?.type === "assistant_message" ? item : undefined;
  if (assistant?.delivery === "async") return true;
  if (assistant?.phase === "commentary" && !message.attachments?.length) return false;
  if (
    assistant?.phase === "final_answer" &&
    assistant.status === "completed" &&
    !assistant.streaming &&
    !message.attachments?.length &&
    !assistant.attachments?.length &&
    message.runId === assistant.runId &&
    repeatsHomeResult(previous, assistant, message.text.trim())
  ) {
    return false;
  }
  return (
    latestRun === null ||
    latestRun.runId !== (message.runId ?? assistant?.runId) ||
    !ACTIVE_RUN_STATUSES.has(latestRun.status)
  );
}

/** The thread behind the private result Main answers in this item's run. */
export const homeResultThread = (item: OrchestrationV2TurnItem | undefined) =>
  item?.type === "notification" && item.source.kind === "system"
    ? item.source.resultThread
    : undefined;

export const homeKey = (home: Pick<HomeHost, "environmentId" | "threadId">) =>
  scopedThreadKey(scopeThreadRef(home.environmentId, home.threadId));

export { sentHomeReply, withHomeReply, type SentHomeReply } from "./homeReply.fork.ts";

export interface HomeReply {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly source?: HomeNoticeNotificationSource;
  readonly answer?: string;
}

export const homeReplyAtom = Atom.family((_threadKey: string | null) =>
  Atom.make<HomeReply | null>(null).pipe(Atom.keepAlive),
);

export function homeDraftKey(threadKey: string, reply: HomeReply | null) {
  return reply?.source?.notice === "ask" ? `${threadKey}~home-reply~${reply.id}` : threadKey;
}

/** A secret or link card is its own request, so its item id names the request. */
const asksForCard = (source: HomeNoticeNotificationSource) =>
  source.requestItemId !== undefined &&
  RuntimeRequestId.make(source.requestItemId) === source.requestId;

export function homeAnswerControl(
  source: HomeNoticeNotificationSource,
  card?: OrchestrationV2TurnItem | null,
) {
  const { requestId, questions } = source;
  if (source.notice !== "ask") return null;
  if (requestId === undefined) {
    return !source.requestItemId && !source.approval && !questions
      ? { kind: "message" as const }
      : null;
  }
  if (source.approval) return { kind: "approval" as const, requestId };
  if (asksForCard(source)) {
    return (card?.type === "secret_request" || card?.type === "link_request") &&
      card.id === source.requestItemId &&
      card.threadId === source.threadId
      ? { kind: "card" as const, item: card }
      : null;
  }
  const question = questions?.length === 1 ? questions[0] : undefined;
  if (!question) return null;
  return {
    kind: "question" as const,
    requestId,
    questionId: question.id,
    options: question.options,
  };
}

export function homePlainAnswerTarget(routeThreadKey: string, target: HomeReply) {
  const { source } = target;
  if (!source || homeAnswerControl(source)?.kind !== "message") return null;
  const key = JSON.stringify([routeThreadKey, source.environmentId, source.threadId, target.id]);
  const messageId = MessageId.make(`home-answer:${key}`);
  return {
    commandId: CommandId.make(messageId),
    messageId,
    itemId: TurnItemId.make(`turn-item:message:${encodeURIComponent(messageId)}`),
  };
}

export function homeAnswerItemId(
  source: HomeNoticeNotificationSource,
  plainTarget: ReturnType<typeof homePlainAnswerTarget>,
  shell: HomeChildShell | null | undefined,
  noticeAt?: string,
) {
  if (plainTarget) {
    if (noticeAt && shell && (shell.latestUserAuthoredMessageAt ?? "") <= noticeAt) return null;
    return plainTarget.itemId;
  }
  if (!source.requestId) return null;
  if (!asksForCard(source) && shell?.source.pendingRuntimeRequest?.id === source.requestId)
    return null;
  return source.requestItemId;
}

export function homeRequestResult(
  source: HomeNoticeNotificationSource,
  item: OrchestrationV2GetTurnItemResult["item"] | undefined,
  plainTarget?: ReturnType<typeof homePlainAnswerTarget>,
) {
  if (source.notice !== "ask" || !item || item.threadId !== source.threadId) return null;
  if (item.type === "user_message") {
    return plainTarget &&
      item.id === plainTarget.itemId &&
      item.messageId === plainTarget.messageId &&
      item.createdBy === "user" &&
      item.status === "completed" &&
      homeAnswerControl(source)?.kind === "message"
      ? { status: item.status, answer: item.text }
      : null;
  }
  if (item.id !== source.requestItemId) return null;
  if (item.type === "secret_request" || item.type === "link_request") {
    return RuntimeRequestId.make(item.id) === source.requestId ? { status: item.status } : null;
  }
  if (
    (item.type !== "user_input_request" && item.type !== "approval_request") ||
    item.requestId !== source.requestId
  )
    return null;
  const { status } = item;
  if (item.type === "approval_request") {
    return source.approval && item.approvalDecision
      ? { status, approvalDecision: item.approvalDecision }
      : { status };
  }
  if (
    source.approval ||
    status !== "completed" ||
    item.questionAnswer?.requestId !== source.requestId
  )
    return { status };
  const answers = item.questionAnswer.answers;
  const text = item.questions.flatMap((question) => {
    if (source.questions && !source.questions.some((candidate) => candidate.id === question.id))
      return [];
    if (!Object.hasOwn(answers, question.id)) return [];
    const value = getQuestionAnswerText(answers[question.id], question).trim();
    if (!value) return [];
    return [item.questions.length === 1 ? value : `${question.header}: ${value}`];
  });
  return { status, answer: text.join("\n") || undefined };
}

export const homeAnswerAtom = Atom.family((_key: string) =>
  Atom.make<{ draft: string; sent: string | null; sending?: boolean }>({
    draft: "",
    sent: null,
  }).pipe(Atom.setIdleTTL(5 * 60_000)),
);

export interface HomeQuestion {
  readonly itemId: TurnItemId;
  readonly source: HomeNoticeNotificationSource;
  readonly text: string;
}

export function homeRequestKey(source: HomeNoticeNotificationSource) {
  return source.requestId === undefined
    ? undefined
    : JSON.stringify([source.environmentId, source.threadId, source.requestId]);
}

export function homeNoticeText(source: HomeNoticeNotificationSource, summary: string) {
  const text = source.text ?? summary;
  const options = source.questions?.length === 1 ? source.questions[0]?.options : undefined;
  if (!options?.length) return text;
  const lines = text.split("\n");
  const start = lines.length - options.length;
  if (
    start <= 0 ||
    !options.every(({ label }, i) => {
      const line = lines[start + i];
      return line === `- ${label}` || line === `- ${label}: ${label}`;
    })
  )
    return text;
  return lines.slice(0, start).join("\n").trimEnd();
}

export function homeReplyText(reply: HomeReply) {
  return reply.answer ? `${reply.text}\n${reply.answer}` : reply.text;
}

export function formatHomeReply(quote: HomeReply, message: string) {
  const author = quote.source ? formatThreadLink(quote.source) : quote.title;
  const excerpt = homeReplyText(quote).trim().replaceAll("\n", "\n> ");
  return `> ${author} · ${excerpt}\n\n${message}`;
}

export function legacyHomeReplies(main: EnvironmentThreadStructure) {
  const sources = new Map<string, TurnItemId | null>();
  const replies = new Map<string, TurnItemId>();
  const candidates = main.projection.turnItems.filter(
    (item) =>
      item.type === "notification" || (item.type === "user_message" && item.text.startsWith("> [")),
  );
  for (const item of candidates.sort((a, b) => a.ordinal - b.ordinal)) {
    if (item.threadId !== main.projection.thread.id) continue;
    if (
      item.type === "notification" &&
      item.source.kind === "home" &&
      item.source.notice === "ask"
    ) {
      const { source } = item;
      if (source.environmentId !== main.environmentId) continue;
      const text = homeNoticeText(source, item.summary);
      if (!text.trim()) continue;
      const prefix = formatHomeReply({ id: item.id, title: source.title, source, text }, "");
      sources.set(prefix, sources.has(prefix) ? null : item.id);
    } else if (item.type === "user_message" && item.createdBy === "user" && !item.context) {
      const end = item.text.indexOf("\n\n");
      if (end < 0 || !item.text.slice(end + 2).trim()) continue;
      const id = sources.get(item.text.slice(0, end + 2));
      if (id) replies.set(item.messageId, id);
    }
  }
  return replies;
}

type MainAsk = HomeOpenAsk &
  HomeQuestion & {
    readonly requestId: RuntimeRequestId | undefined;
    readonly mainSentAt: string | undefined;
    readonly requestAskAt: string | undefined;
  };

const isSendTarget = Schema.is(
  Schema.Struct({ threadId: ThreadId, environmentId: Schema.optional(EnvironmentId) }),
);
const sendsByMain = new WeakMap<EnvironmentThreadStructure, ReadonlyMap<string, string>>();

export function mainSentAt(main: EnvironmentThreadStructure | null, target: ScopedThreadRef) {
  if (main === null) return undefined;
  const cached = sendsByMain.get(main);
  if (cached) return cached.get(scopedThreadKey(target));
  const sends = new Map<string, string>();
  for (const item of main.projection.turnItems) {
    if (
      item.type !== "dynamic_tool" ||
      item.status !== "completed" ||
      resolveT3McpToolId(item.toolName) !== "t3_thread_send" ||
      !isSendTarget(item.input) ||
      compactDynamicToolOutput(item.output)?.isError
    ) {
      continue;
    }
    const { environmentId = main.environmentId, threadId } = item.input;
    const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
    const at = DateTime.formatIso(item.completedAt ?? item.updatedAt);
    if (at > (sends.get(key) ?? "")) sends.set(key, at);
  }
  sendsByMain.set(main, sends);
  return sends.get(scopedThreadKey(target));
}

const SETTLED_ITEM_STATUSES: ReadonlySet<OrchestrationV2TurnItemStatus | undefined> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

const requestAsksByMain = new WeakMap<EnvironmentThreadStructure, ReadonlyMap<string, string>>();

export function mainRequestAskAt(main: EnvironmentThreadStructure | null, target: ScopedThreadRef) {
  if (main === null) return undefined;
  const cached = requestAsksByMain.get(main);
  if (cached) return cached.get(scopedThreadKey(target));
  const asks = new Map<string, string>();
  for (const item of main.projection.turnItems) {
    if (
      item.type !== "notification" ||
      item.source.kind !== "home" ||
      item.source.notice !== "ask" ||
      item.source.requestId === undefined
    ) {
      continue;
    }
    const key = scopedThreadKey(scopeThreadRef(item.source.environmentId, item.source.threadId));
    const at = DateTime.formatIso(item.startedAt ?? item.updatedAt);
    if (at > (asks.get(key) ?? "")) asks.set(key, at);
  }
  requestAsksByMain.set(main, asks);
  return asks.get(scopedThreadKey(target));
}

const mainAsks = (main: EnvironmentThreadStructure): Array<MainAsk> =>
  main.projection.turnItems
    .filter((item) => item.type === "notification")
    .sort((a, b) => a.ordinal - b.ordinal)
    .flatMap((item) =>
      item.source.kind === "home" && item.source.notice === "ask"
        ? [
            {
              itemId: item.id,
              source: item.source,
              text: homeNoticeText(item.source, item.summary),
              ref: scopeThreadRef(item.source.environmentId, item.source.threadId),
              title: item.source.title,
              since: DateTime.formatIso(item.startedAt ?? item.updatedAt),
              requestId: item.source.requestId,
              mainSentAt:
                item.source.requestId === undefined ? mainSentAt(main, item.source) : undefined,
              requestAskAt:
                item.source.requestId === undefined
                  ? mainRequestAskAt(main, item.source)
                  : undefined,
            },
          ]
        : [],
    );

/** Main's ask cards whose thread still waits on the user. */
function openMainAsks(
  asks: ReadonlyArray<MainAsk>,
  shells: ReadonlyArray<HomeChildShell>,
): Array<HomeOpenAsk> {
  if (asks.length === 0) return [];
  const wanted = new Set(asks.map((ask) => scopedThreadKey(ask.ref)));
  const shellByKey = new Map<string, HomeChildShell>();
  for (const shell of shells) {
    const key = scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id));
    if (wanted.has(key)) shellByKey.set(key, shell);
  }
  return asks.flatMap(({ requestId, mainSentAt, requestAskAt, ...ask }) => {
    const shell = shellByKey.get(scopedThreadKey(ask.ref));
    // A shell names one pending request, which may hide this one; either way the thread waits on it.
    if (requestId !== undefined) {
      if (!shell?.source.pendingRuntimeRequest) return [];
      const need = homeChildAttention(shell);
      return [
        {
          ...ask,
          since: DateTime.formatIso(shell.source.pendingRuntimeRequest.createdAt),
          ...(need === "approval" ? { need } : {}),
        },
      ];
    }
    if (shell?.archivedAt != null) return [];
    const state = homeAskState({
      requestId,
      noticeAt: ask.since,
      shell: shell === undefined ? null : { ...shell, pendingRequestId: null },
      mainSentAt,
      requestAskAt,
      requestCardStatus: null,
    });
    return state === "open" ? [ask] : [];
  });
}

export function createHomeChildAtoms<E>(input: {
  readonly label: string;
  readonly homesAtom: Atom.Atom<ReadonlyArray<HomeHost>>;
  readonly threadShellsAtom: Atom.Atom<ReadonlyArray<HomeChildShell>>;
  readonly turnItem?: (target: {
    environmentId: EnvironmentId;
    input: OrchestrationV2GetTurnItemInput;
  }) => Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2GetTurnItemResult, unknown>>;
  readonly threadStructureAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<EnvironmentThreadStructure | null>;
  readonly configValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
  readonly linkNamesAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<{ readonly links: ReadonlyArray<PeerLinkName> }, E>>;
}) {
  const linkedFromAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlySet<EnvironmentId> => {
      if (!offersLinkedEnvironments(get(input.configValueAtom(environmentId)))) return NO_LINKS;
      const names = get(input.linkNamesAtom(environmentId));
      return AsyncResult.isSuccess(names)
        ? new Set(names.value.links.map((link) => link.environmentId))
        : NO_LINKS;
    }).pipe(Atom.withLabel(`${input.label}:linked-from:${environmentId}`)),
  );
  const launchedBy = (get: Atom.AtomContext, key: string) => {
    const homes = get(input.homesAtom);
    const home = homes.find((candidate) => homeKey(candidate) === key);
    if (home === undefined) return { home: null, launched: [], orchestrator: undefined };
    const launched = get(input.threadShellsAtom).filter(
      (shell) =>
        isHomeChild(shell) &&
        launchingHome(shell.environmentId, homes, (environmentId) =>
          get(linkedFromAtom(environmentId)),
        ) === home,
    );
    const orchestrator = get(input.threadShellsAtom).find(
      (shell) =>
        shell.environmentId === home.environmentId && shell.id === home.orchestratorThreadId,
    );
    return { home, launched, orchestrator };
  };
  const shellRevisionAtom = Atom.family((key: string) => {
    const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
    return Atom.make(
      (get) =>
        get(input.threadShellsAtom).find(
          (thread) => thread.environmentId === environmentId && thread.id === threadId,
        )?.updatedAt ?? "unloaded",
    ).pipe(Atom.withLabel(`${input.label}:shell-revision:${key}`));
  });
  // A shell tick names a new revision, so its read starts empty or may fail; the item last read
  // keeps an open card's form mounted, with what the user typed, until a new read lands. A
  // settled item never changes, so it stops following ticks.
  const turnItemFamily = Atom.family((key: string) => {
    const [environmentId, threadId, itemId] = JSON.parse(key) as [
      EnvironmentId,
      ThreadId,
      TurnItemId,
    ];
    return Atom.make((get): AsyncResult.AsyncResult<OrchestrationV2GetTurnItemResult, unknown> => {
      if (!input.turnItem) return AsyncResult.initial();
      const previous = Option.getOrUndefined(
        get.self<AsyncResult.AsyncResult<OrchestrationV2GetTurnItemResult, unknown>>(),
      );
      const held = previous && AsyncResult.isSuccess(previous) ? previous : undefined;
      if (held && !held.waiting && SETTLED_ITEM_STATUSES.has(held.value.item?.status)) return held;
      const revision = get(shellRevisionAtom(JSON.stringify([environmentId, threadId])));
      const next = get(input.turnItem({ environmentId, input: { threadId, itemId, revision } }));
      if (!held || AsyncResult.isSuccess(next)) return next;
      return AsyncResult.success(held.value, { waiting: AsyncResult.isInitial(next) });
    }).pipe(Atom.withLabel(`${input.label}:turn-item:${key}`));
  });
  /** An ask's item in its thread, read under the thread's latest shell revision. */
  const homeTurnItemAtom = (target: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) => turnItemFamily(JSON.stringify([target.environmentId, target.threadId, target.itemId]));
  const mainAsksAtom = Atom.family((key: string) =>
    Atom.make((get) => {
      const ref = parseScopedThreadKey(key);
      const structure = ref === null ? null : get(input.threadStructureAtom(ref));
      return structure === null ? [] : mainAsks(structure);
    }).pipe(Atom.withLabel(`${input.label}:asks:${key}`)),
  );
  const legacyHomeRepliesAtom = Atom.family((key: string | null) =>
    Atom.make((get) => {
      const ref = key && parseScopedThreadKey(key);
      const main = ref ? get(input.threadStructureAtom(ref)) : null;
      return main ? legacyHomeReplies(main) : null;
    }),
  );
  const homeQuestionsAtom = Atom.family((key: string) =>
    Atom.make((get): ReadonlyArray<HomeQuestion> => {
      const asks = get(mainAsksAtom(key));
      if (!asks.length) return [];
      const shells = new Map(
        get(input.threadShellsAtom).map(
          (shell) =>
            [scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id)), shell] as const,
        ),
      );
      const seen = new Set<string>();
      return asks.filter((ask) => {
        const requestKey = homeRequestKey(ask.source);
        if (requestKey) {
          if (seen.has(requestKey)) return false;
          seen.add(requestKey);
        }
        const shell = shells.get(scopedThreadKey(ask.ref));
        if (!shell || shell.archivedAt !== null) return false;
        const pendingRequestId = shell.source.pendingRuntimeRequest?.id ?? null;
        const itemId = ask.source.requestItemId;
        const detail =
          itemId && pendingRequestId && pendingRequestId !== ask.requestId
            ? get(homeTurnItemAtom({ ...ask.ref, itemId }))
            : null;
        return (
          homeAskState({
            requestId: ask.requestId,
            noticeAt: ask.since,
            shell: { ...shell, pendingRequestId },
            mainSentAt: ask.mainSentAt,
            requestAskAt: ask.requestAskAt,
            requestCardStatus:
              detail && AsyncResult.isSuccess(detail) ? (detail.value.item?.status ?? null) : null,
          }) === "open"
        );
      });
    }).pipe(Atom.withLabel(`${input.label}:questions:${key}`)),
  );
  const homeComposerReplyAtom = Atom.family((key: string | null) =>
    Atom.make((get) => {
      const reply = get(homeReplyAtom(key));
      const source = reply?.source;
      if (!key || !reply || source?.notice !== "ask" || source.approval || !input.turnItem)
        return reply;
      const plainTarget = homePlainAnswerTarget(key, reply);
      const shell = get(input.threadShellsAtom).find(
        (thread) => thread.environmentId === source.environmentId && thread.id === source.threadId,
      );
      const itemId = homeAnswerItemId(source, plainTarget, shell);
      if (!itemId) return reply;
      const detail = get(homeTurnItemAtom({ ...source, itemId }));
      const answer =
        AsyncResult.isSuccess(detail) &&
        homeRequestResult(source, detail.value.item, plainTarget)?.answer;
      return answer ? { ...reply, answer } : reply;
    }),
  );
  const childrenFamily = (sidebar: boolean) =>
    Atom.family((key: string) => {
      let previous = EMPTY_HOME_CHILDREN;
      return Atom.make((get) => {
        const { home, launched, orchestrator } = launchedBy(get, key);
        const includeAsks =
          !sidebar ||
          launched.some(
            (shell) => shell.settledOverride !== "settled" && !shell.source.pendingRuntimeRequest,
          );
        const next =
          home === null
            ? EMPTY_HOME_CHILDREN
            : selectHomeChildren(
                launched,
                scopeThreadRef(home.environmentId, home.threadId),
                orchestrator,
                includeAsks
                  ? openMainAsks(get(mainAsksAtom(key)), get(input.threadShellsAtom))
                  : [],
              );
        if (!sameHomeChildren(previous, next)) previous = next;
        return previous;
      }).pipe(Atom.withLabel(`${input.label}:${sidebar ? "children" : "status"}:${key}`));
    });
  const homeChildrenAtom = childrenFamily(true);
  const homeWorkerQuestionAtom = Atom.family((key: string) =>
    Atom.make((get) => {
      const ref = parseScopedThreadKey(key);
      if (!ref || !isHomeLaunchedThreadId(ref.threadId)) return false;
      const home = launchingHome(ref.environmentId, get(input.homesAtom), (id) =>
        get(linkedFromAtom(id)),
      );
      if (!home) return false;
      return get(homeChildrenAtom(homeKey(home))).needsYou.some(
        (child) => child.need === "question" && scopedThreadKey(child.ref) === key,
      );
    }),
  );
  return {
    homeChildrenAtom,
    homeWorkerQuestionAtom,
    homeStatusAtom: childrenFamily(false),
    homeQuestionsAtom,
    homeComposerReplyAtom,
    homeTurnItemAtom,
    legacyHomeRepliesAtom,
  };
}

/** A shell names only its thread's newest pending request, so judge another by its own card. */
export function homeAskState(input: {
  readonly requestId: RuntimeRequestId | undefined;
  readonly noticeAt: string;
  readonly shell: {
    readonly pendingRequestId: RuntimeRequestId | null;
    readonly settledOverride: HomeChildShell["settledOverride"];
    readonly latestUserMessageAt: string | null;
    readonly latestUserAuthoredMessageAt?: string | null | undefined;
  } | null;
  readonly mainSentAt?: string | undefined;
  readonly requestAskAt?: string | undefined;
  readonly requestCardStatus: OrchestrationV2TurnItemStatus | null;
}): "open" | "answered" | "closed" | "unknown" {
  const { requestId, shell, noticeAt } = input;
  if (requestId === undefined) {
    if (
      (input.mainSentAt ?? "") > noticeAt ||
      (shell?.latestUserAuthoredMessageAt ?? "") > noticeAt
    ) {
      return "answered";
    }
    if ((input.requestAskAt ?? "") > noticeAt) return "closed";
    if (shell === null) return "unknown";
    if (shell.settledOverride === "settled") return "closed";
    return (shell.latestUserMessageAt ?? "") > noticeAt ? "unknown" : "open";
  }
  if (shell?.pendingRequestId === requestId) return "open";
  switch (input.requestCardStatus) {
    case "pending":
    case "running":
    case "waiting":
      return "open";
    case "completed":
      return "answered";
    case "failed":
    case "cancelled":
    case "interrupted":
      return "closed";
    case "idle":
    case null:
      return "unknown";
  }
}
