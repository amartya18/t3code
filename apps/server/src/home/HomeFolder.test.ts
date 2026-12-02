import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as HomeFolder from "./HomeFolder.ts";

it.effect("knows which paths are Home's folder or inside it", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-home-folder-" });
    const folder = yield* HomeFolder.HomeFolder.pipe(
      Effect.provide(
        HomeFolder.layer.pipe(
          Layer.provide(ServerConfig.layerTest(baseDir, baseDir)),
          Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
          Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
        ),
      ),
    );
    const home = path.resolve(baseDir, "home");
    assert.equal(folder.root, home);
    assert.isTrue(folder.contains(home));
    assert.isTrue(folder.contains(path.join(home, "notes")));
    assert.isTrue(folder.contains(path.join(home, "..notes")));
    assert.isFalse(folder.contains(`${home}work`));
    assert.isFalse(folder.contains(baseDir));
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it("keeps the user's Home instructions while refreshing T3's section", () => {
  const fresh = HomeFolder.refreshHomeAgents(null);
  assert.isNotNull(fresh);
  const edited = fresh!
    .replace("You are Home", "You were Home")
    .concat("\nAlways answer in French.\n");
  const refreshed = HomeFolder.refreshHomeAgents(edited);
  assert.include(refreshed!, "You are Home");
  assert.include(refreshed!, "Always answer in French.");
  assert.isNull(HomeFolder.refreshHomeAgents(refreshed));
  assert.isNull(HomeFolder.refreshHomeAgents("# My own file\n"));
});
