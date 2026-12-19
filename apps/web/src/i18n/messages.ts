import { getMessages, mSource, onLocaleChange, type M, type Msg } from "gt-react";

export type MessageResolver = M;

/** `T` as a constant table holds it: its `label` is still a `msg()` message for `m()` to resolve. */
export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;

let current: M = mSource;
const refresh = () => {
  void getMessages().then(
    (resolver) => {
      current = resolver;
    },
    () => undefined,
  );
};
refresh();
onLocaleChange(refresh);

/**
 * Resolves a `msg()` message in the language on screen, at call time, for the fork's code outside
 * React. English until the first catalog loads, and in unit tests.
 */
export const m = ((message, values) => current(message, values)) as M;
