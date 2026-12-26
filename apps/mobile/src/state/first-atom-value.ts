import type * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "./atom-registry";

export function firstAtomValue<A>(atom: Atom.Atom<A | null>, waitMs: number): Promise<A | null> {
  return new Promise((resolve) => {
    const finish = (value: A | null) => {
      clearTimeout(timer);
      stop();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), waitMs);
    const stop = appAtomRegistry.subscribe(atom, (value) => {
      if (value !== null) finish(value);
    });
    const now = appAtomRegistry.get(atom);
    if (now !== null) finish(now);
  });
}
