import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ClientDiagnostics from "./ClientDiagnostics.ts";

it.effect("saves each report once as received, and keeps the newest 200", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const diagnostics = yield* ClientDiagnostics.ClientDiagnostics;
    const directory = `${(yield* ServerConfig.ServerConfig).stateDir}/diagnostics`;
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    const old = Array.from({ length: 200 }, (_, index) => `1969-12-31T00-00-00.${1000 + index}Z`);
    for (const name of old) yield* fileSystem.writeFileString(`${directory}/${name}.json`, "{}");

    const json = '{"crashDiagnostics":[{"version":"1.0.0"}]}';
    yield* diagnostics.submit({ json });
    yield* diagnostics.submit({ json });

    const names = (yield* fileSystem.readDirectory(directory)).toSorted();
    assert.lengthOf(names, 200);
    assert.strictEqual(names[0], `${old[1]}.json`);
    const saved = names[199]!;
    assert.match(saved, /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[0-9a-f]{12}\.json$/u);
    assert.strictEqual(yield* fileSystem.readFileString(`${directory}/${saved}`), json);
  }).pipe(
    Effect.provide(
      ClientDiagnostics.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-client-diag-" })),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);
