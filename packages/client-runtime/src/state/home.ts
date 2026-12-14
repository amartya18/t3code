import {
  type EnvironmentId,
  type PeerLinkName,
  type ServerConfig,
  type ServerSettings,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import { offersLinkedEnvironments } from "../linkRequest.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import {
  EMPTY_HOME_CHILDREN,
  type HomeChildShell,
  homeChildAttention,
  isHomeChild,
  rollUpHomeAttention,
  sameHomeChildren,
  selectHomeChildren,
} from "./homeChildren.ts";
import { createAtomCommandScheduler, createEnvironmentRpcCommand } from "./runtime.ts";

/** Turns Home on, off, or fresh on the environment that hosts it. */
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
  };
}

export interface HomeHost {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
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
>(threads: readonly T[], homes: ReadonlyArray<HomeHost>): readonly T[] {
  if (homes.length === 0) return threads;
  return threads.filter(
    (thread) =>
      !homes.some(
        (home) => thread.id === home.threadId && thread.environmentId === home.environmentId,
      ),
  );
}

const sameHomes = (left: ReadonlyArray<HomeHost>, right: ReadonlyArray<HomeHost>) =>
  left.length === right.length &&
  left.every(
    (home, index) =>
      home.environmentId === right[index]!.environmentId &&
      home.threadId === right[index]!.threadId,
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
      const threadId = get(input.settingsValueAtom(environmentId))?.home.threadId ?? null;
      if (threadId === null) continue;
      if (environmentId === primary) next.unshift({ environmentId, threadId });
      else next.push({ environmentId, threadId });
    }
    if (!sameHomes(previous, next)) previous = next;
    return previous;
  }).pipe(Atom.withLabel("environment-data:home:homes"));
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

export const homeKey = (home: HomeHost) =>
  scopedThreadKey(scopeThreadRef(home.environmentId, home.threadId));

export function createHomeChildAtoms<E>(input: {
  readonly label: string;
  readonly homesAtom: Atom.Atom<ReadonlyArray<HomeHost>>;
  readonly threadShellsAtom: Atom.Atom<ReadonlyArray<HomeChildShell>>;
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
    if (home === undefined) return { home: null, launched: [] };
    const launched = get(input.threadShellsAtom).filter(
      (shell) =>
        isHomeChild(shell) &&
        launchingHome(shell.environmentId, homes, (environmentId) =>
          get(linkedFromAtom(environmentId)),
        ) === home,
    );
    return { home, launched };
  };
  return {
    homeChildrenAtom: Atom.family((key: string) => {
      let previous = EMPTY_HOME_CHILDREN;
      return Atom.make((get) => {
        const { home, launched } = launchedBy(get, key);
        const next =
          home === null
            ? EMPTY_HOME_CHILDREN
            : selectHomeChildren(launched, scopeThreadRef(home.environmentId, home.threadId));
        if (!sameHomeChildren(previous, next)) previous = next;
        return previous;
      }).pipe(Atom.withLabel(`${input.label}:children:${key}`));
    }),
    homeChildAttentionAtom: Atom.family((key: string) =>
      Atom.make((get) =>
        rollUpHomeAttention(launchedBy(get, key).launched.map(homeChildAttention)),
      ).pipe(Atom.withLabel(`${input.label}:child-attention:${key}`)),
    ),
  };
}
