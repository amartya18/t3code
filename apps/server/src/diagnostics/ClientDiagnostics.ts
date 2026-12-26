// oxlint-disable effecttsgo/node-builtin-import -- Hashes client diagnostics with node:crypto at the server boundary.
import * as NodeCrypto from "node:crypto";

import {
  ClientDiagnosticSubmitError,
  type ClientDiagnosticSubmitInput,
} from "@t3tools/contracts/clientDiagnostics";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";

const REPORTS_KEPT = 200;

export class ClientDiagnostics extends Context.Service<
  ClientDiagnostics,
  {
    /** Saves one report as `<stateDir>/diagnostics/<received at>-<content hash>.json`. */
    readonly submit: (
      input: ClientDiagnosticSubmitInput,
    ) => Effect.Effect<void, ClientDiagnosticSubmitError>;
  }
>()("t3/diagnostics/ClientDiagnostics") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join((yield* ServerConfig.ServerConfig).stateDir, "diagnostics");

  const submit = Effect.fn("ClientDiagnostics.submit")(
    function* ({ json }: ClientDiagnosticSubmitInput) {
      const ending = `-${NodeCrypto.hash("sha256", json).slice(0, 12)}.json`;
      yield* fileSystem.makeDirectory(directory, { recursive: true });
      const saved = (yield* fileSystem.readDirectory(directory))
        .filter((name) => name.endsWith(".json"))
        .toSorted();
      // A client that missed the answer sends the same report again on its next launch.
      if (saved.some((name) => name.endsWith(ending))) return;
      const receivedAt = DateTime.formatIso(yield* DateTime.now).replaceAll(":", "-");
      yield* fileSystem.writeFileString(path.join(directory, `${receivedAt}${ending}`), json);
      for (const name of saved.slice(0, -(REPORTS_KEPT - 1))) {
        yield* fileSystem.remove(path.join(directory, name), { force: true });
      }
    },
    Effect.mapError((cause) => new ClientDiagnosticSubmitError({ cause })),
  );

  return ClientDiagnostics.of({ submit });
});

export const layer = Layer.effect(ClientDiagnostics, make);
