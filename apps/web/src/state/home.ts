import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  createHomeChildAtoms,
  createHomeEnvironmentAtoms,
  createHomesAtom,
} from "@t3tools/client-runtime/state/home";
import { isHomeProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { orchestrationEnvironment } from "./orchestration";
import { peerLinkEnvironment } from "./peerLinks";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { serverEnvironment } from "./server";
import { environmentThreadDetails, environmentThreadShells } from "./threads";

export const homeEnvironment = createHomeEnvironmentAtoms(connectionAtomRuntime);

export const homesAtom = createHomesAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  settingsValueAtom: serverEnvironment.settingsValueAtom,
  primaryEnvironmentIdAtom,
});

export const {
  homeChildrenAtom,
  homeWorkerQuestionAtom,
  homeStatusAtom,
  homeQuestionsAtom,
  homeComposerReplyAtom,
  homeTurnItemAtom,
  legacyHomeRepliesAtom,
} = createHomeChildAtoms({
  label: "web-home",
  homesAtom,
  threadShellsAtom: environmentThreadShells.threadShellsAtom,
  turnItem: orchestrationEnvironment.turnItem,
  threadStructureAtom: environmentThreadDetails.quietThreadAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  linkNamesAtom: (environmentId) => peerLinkEnvironment.names({ environmentId, input: {} }),
});

let previousRoots: ReadonlyMap<EnvironmentId, string> = new Map();
/** Each environment's Home folder. It belongs to Home alone, so pickers skip it. */
export const homeWorkspaceRootsAtom = Atom.make((get) => {
  const next = new Map<EnvironmentId, string>();
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    const root = get(serverEnvironment.configValueAtom(environmentId))?.homeWorkspaceRoot;
    if (root !== undefined) next.set(environmentId, root);
  }
  const unchanged =
    next.size === previousRoots.size &&
    [...next].every(([environmentId, root]) => previousRoots.get(environmentId) === root);
  if (!unchanged) previousRoots = next;
  return previousRoots;
}).pipe(Atom.withLabel("web-home-workspace-roots"));

export const isProjectInHomeFolder = (
  roots: ReadonlyMap<EnvironmentId, string>,
  project: { readonly environmentId: EnvironmentId; readonly workspaceRoot: string },
) => isHomeProject(project, roots.get(project.environmentId));
