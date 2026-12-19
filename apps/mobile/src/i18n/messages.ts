import { getMessages, mSource, onLocaleChange, type M } from "gt-react-native";

export type MessageResolver = M;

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
 * React (alerts, stores, notifications). English until the first catalog loads, and in unit tests.
 */
export const m = ((message, values) => current(message, values)) as M;
