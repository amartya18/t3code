import {
  type EnvironmentId,
  type OrchestrationV2TurnItemStatus,
  type PeerLinkName,
  type RuntimeRequestId,
  type ScopedThreadRef,
  type ServerConfig,
  type ServerSettings,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";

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
  orchestratorAsking,
  rollUpHomeAttention,
  sameHomeChildren,
  selectHomeChildren,
} from "./homeChildren.ts";
import type { EnvironmentThreadStructure, ThreadStructureTurnItem } from "./models.ts";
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

/**
 * Every enabled environment's Home. Each server keeps its own, so several can be on at once.
 * The primary environment's Home comes first, then catalog order.
 */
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

/**
 * The Home a `home-launched:` thread on `environmentId` belongs to. Like the server, a Home
 * watches its own environment and the environments its environment links to.
 */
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

export const homeKey = (home: Pick<HomeHost, "environmentId" | "threadId">) =>
  scopedThreadKey(scopeThreadRef(home.environmentId, home.threadId));

// An ask with a request id counts through its thread's pending request instead.
const replyAsks = (turnItems: ReadonlyArray<ThreadStructureTurnItem>): Array<HomeOpenAsk> =>
  turnItems.flatMap((item) =>
    item.type === "notification" &&
    item.source.kind === "home" &&
    item.source.notice === "ask" &&
    item.source.requestId === undefined
      ? [
          {
            ref: scopeThreadRef(item.source.environmentId, item.source.threadId),
            title: item.source.title,
            since: DateTime.formatIso(item.startedAt ?? item.updatedAt),
          },
        ]
      : [],
  );

/** Main's asks made in a thread's reply that are still open. */
function openReplyAsks(
  asks: ReadonlyArray<HomeOpenAsk>,
  shells: ReadonlyArray<HomeChildShell>,
  home: HomeHost,
): Array<HomeOpenAsk> {
  if (asks.length === 0) return [];
  const mainKey = homeKey(home);
  const wanted = new Set([mainKey, ...asks.map((ask) => scopedThreadKey(ask.ref))]);
  const shellByKey = new Map<string, HomeChildShell>();
  for (const shell of shells) {
    const key = scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id));
    if (wanted.has(key)) shellByKey.set(key, shell);
  }
  const mainSpokeAt = shellByKey.get(mainKey)?.latestUserAuthoredMessageAt ?? null;
  return asks.filter((ask) => {
    const shell = shellByKey.get(scopedThreadKey(ask.ref));
    return (
      homeAskState({
        requestId: undefined,
        noticeAt: ask.since,
        shell: shell === undefined ? null : { pendingRequestId: null, ...shell },
        mainSpokeAt,
        requestCardStatus: null,
      }) === "open"
    );
  });
}

/** Each Home's launched threads and what they need, keyed by `homeKey`. */
export function createHomeChildAtoms<E>(input: {
  readonly label: string;
  readonly homesAtom: Atom.Atom<ReadonlyArray<HomeHost>>;
  readonly threadShellsAtom: Atom.Atom<ReadonlyArray<HomeChildShell>>;
  /** Main's timeline, which Main's own view already loads. */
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
  const replyAsksAtom = Atom.family((key: string) =>
    Atom.make((get) => {
      const ref = parseScopedThreadKey(key);
      const structure = ref === null ? null : get(input.threadStructureAtom(ref));
      return structure === null ? [] : replyAsks(structure.projection.turnItems);
    }).pipe(Atom.withLabel(`${input.label}:reply-asks:${key}`)),
  );
  return {
    homeChildrenAtom: Atom.family((key: string) => {
      let previous = EMPTY_HOME_CHILDREN;
      return Atom.make((get) => {
        const { home, launched, orchestrator } = launchedBy(get, key);
        const next =
          home === null
            ? EMPTY_HOME_CHILDREN
            : selectHomeChildren(
                launched,
                scopeThreadRef(home.environmentId, home.threadId),
                orchestrator,
                home.orchestratorThreadId === null
                  ? []
                  : openReplyAsks(get(replyAsksAtom(key)), get(input.threadShellsAtom), home),
              );
        if (!sameHomeChildren(previous, next)) previous = next;
        return previous;
      }).pipe(Atom.withLabel(`${input.label}:children:${key}`));
    }),
    homeChildAttentionAtom: Atom.family((key: string) =>
      Atom.make((get) => {
        const { launched, orchestrator } = launchedBy(get, key);
        return rollUpHomeAttention(
          [...orchestratorAsking(orchestrator), ...launched].map(homeChildAttention),
        );
      }).pipe(Atom.withLabel(`${input.label}:child-attention:${key}`)),
    ),
  };
}

const OPEN_REQUEST_CARD: ReadonlySet<OrchestrationV2TurnItemStatus> = new Set([
  "pending",
  "running",
  "waiting",
]);

/**
 * Whether an ask Main shows is open, answered, or unknown. A shell names only its thread's newest
 * pending request, so another is judged by its card's status. A reply ask is answered by the user
 * writing to its thread, or by a message to it after the user spoke in Main; else it stays unknown.
 */
export function homeAskState(input: {
  readonly requestId: RuntimeRequestId | undefined;
  readonly noticeAt: string;
  readonly shell: {
    readonly pendingRequestId: RuntimeRequestId | null;
    readonly latestUserMessageAt: string | null;
    readonly latestUserAuthoredMessageAt?: string | null | undefined;
  } | null;
  /** When the user last wrote in Main. */
  readonly mainSpokeAt: string | null;
  readonly requestCardStatus: OrchestrationV2TurnItemStatus | null;
}): "open" | "answered" | "unknown" {
  const { requestId, shell, noticeAt } = input;
  if (requestId === undefined) {
    if (shell === null) return "unknown";
    const lastIn = shell.latestUserMessageAt ?? "";
    if (lastIn <= noticeAt) return "open";
    const mainSpokeAt = input.mainSpokeAt ?? "";
    return (shell.latestUserAuthoredMessageAt ?? "") > noticeAt ||
      (mainSpokeAt > noticeAt && lastIn > mainSpokeAt)
      ? "answered"
      : "unknown";
  }
  if (shell?.pendingRequestId === requestId) return "open";
  if (input.requestCardStatus === null) return "unknown";
  return OPEN_REQUEST_CARD.has(input.requestCardStatus) ? "open" : "answered";
}
