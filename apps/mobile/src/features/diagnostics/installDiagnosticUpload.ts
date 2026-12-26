import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { requireOptionalNativeModule } from "expo";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { homesAtom } from "../../state/home";
import { serverEnvironment } from "../../state/server";

interface DiagnosticStore {
  readonly pending: () => Promise<ReadonlyArray<{ readonly id: string; readonly json: string }>>;
  readonly remove: (id: string) => Promise<void>;
}

const homeSessionAtom = Atom.make((get) => {
  const environmentId = get(homesAtom)[0]?.environmentId;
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
