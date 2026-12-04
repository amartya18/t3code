import {
  createHomeEnvironmentAtoms,
  createUserHomeAtom,
  userHomeThreadRef,
} from "@t3tools/client-runtime/state/home";
import {
  EMPTY_HOME_CHILDREN,
  homeChildAttention,
  isHomeChild,
  rollUpHomeAttention,
  sameHomeChildren,
  selectHomeChildren,
} from "@t3tools/client-runtime/state/home-children";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";

export const homeEnvironment = createHomeEnvironmentAtoms(connectionAtomRuntime);

export const userHomeAtom = createUserHomeAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  settingsValueAtom: serverEnvironment.settingsValueAtom,
});

export const homeChildAttentionAtom = Atom.make((get) =>
  rollUpHomeAttention(
    get(environmentThreadShells.threadShellsAtom).filter(isHomeChild).map(homeChildAttention),
  ),
).pipe(Atom.withLabel("mobile-home-child-attention"));

let previousChildren = EMPTY_HOME_CHILDREN;
export const homeChildrenAtom = Atom.make((get) => {
  const homeRef = userHomeThreadRef(get(userHomeAtom));
  const next =
    homeRef === null
      ? EMPTY_HOME_CHILDREN
      : selectHomeChildren(get(environmentThreadShells.threadShellsAtom), homeRef);
  if (!sameHomeChildren(previousChildren, next)) previousChildren = next;
  return previousChildren;
}).pipe(Atom.withLabel("mobile-home-children"));
