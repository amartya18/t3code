import {
  createHomeChildAtoms,
  createHomeEnvironmentAtoms,
  createHomesAtom,
} from "@t3tools/client-runtime/state/home";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { orchestrationEnvironment } from "./orchestration";
import { peerLinkEnvironment } from "./peerLinks";
import { serverEnvironment } from "./server";
import { environmentThreadDetails, environmentThreadShells } from "./threads";

export const homeEnvironment = createHomeEnvironmentAtoms(connectionAtomRuntime);

export const homesAtom = createHomesAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  settingsValueAtom: serverEnvironment.settingsValueAtom,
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
  label: "mobile-home",
  homesAtom,
  threadShellsAtom: environmentThreadShells.threadShellsAtom,
  turnItem: orchestrationEnvironment.turnItem,
  threadStructureAtom: environmentThreadDetails.quietThreadAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  linkNamesAtom: (environmentId) => peerLinkEnvironment.names({ environmentId, input: {} }),
});
