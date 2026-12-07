import { userHomeThreadRef } from "@t3tools/client-runtime/state/home";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { requireOptionalNativeModule } from "expo";
import { Atom, AsyncResult } from "effect/reactivity";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { userHomeAtom } from "../../state/home";
import { serverEnvironment } from "../../state/server";

interface DiagnosticStore {
  readonly pending: () => Promise<ReadonlyArray<{ readonly id: string; readonly json: string }>>;
  readonly remove: (id: string) => Promise<void>;
}

const homeSessionAtom = Atom.make((get) => {
  const environmentId = userHomeThreadRef(get(userHomeAtom))?.environmentId;
  if (environmentId === undefined) return null;
  const generation = get(environmentCatalog.sessionGenerationAtom(environmentId));
  return generation === 0 ? null : { environmentId, generation };
}).pipe(Atom.withLabel("diagnostics:home-session"));

export function installDiagnosticUpload(): () => void {
  const store = requireOptionalNativeModule<DiagnosticStore>("T3Diagnostics");
  if (store === null) return () => {};
  return appAtomRegistry.subscribe(
    homeSessionAtom,
    async (session) => {
      if (session === null) return;
      const { environmentId } = session;
      for (const { id, json } of await store.pending()) {
        const result = await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.submitClientDiagnostic,
          { environmentId, input: { json } },
          { reportFailure: false, reportDefect: false },
        );
        if (AsyncResult.isSuccess(result)) await store.remove(id);
      }
    },
    { immediate: true },
  );
}
