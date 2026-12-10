import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "./TaskFolders.ts";
import {
  layerTaskFoldersWithGit,
  taskFoldersTestProjectId as projectId,
  type TaskFoldersTestState,
} from "./TaskFolders.testkit.ts";

const layer = (state: TaskFoldersTestState) =>
  layerTaskFoldersWithGit(state).pipe(
    Layer.provideMerge(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-task-folders-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

const withState = <A, E>(
  test: (
    state: TaskFoldersTestState,
  ) => Effect.Effect<A, E, Layer.Success<ReturnType<typeof layer>> | Scope.Scope>,
) => {
  const state: TaskFoldersTestState = { workspaceRoot: "/unset", trackedFolders: [], thread: null };
  return test(state).pipe(Effect.provide(layer(state)), Effect.scoped);
};

const fixture = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const taskFolders = yield* TaskFolders.TaskFolders;
  const tmp = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-task-folders-" }),
  );
  const run = (cwd: string, ...args: ReadonlyArray<string>) =>
    git
      .execute({ operation: "task-folders-test", cwd, args })
      .pipe(Effect.map((result) => result.stdout.trim()));
  const repository = Effect.fnUntraced(function* (relative: string) {
    const folder = path.join(tmp, relative);
    yield* fileSystem.makeDirectory(folder, { recursive: true });
    yield* run(folder, "init", "-b", "main");
    yield* run(folder, "config", "user.email", "task-folders@example.test");
    yield* run(folder, "config", "user.name", "Task folders");
    yield* fileSystem.writeFileString(path.join(folder, "README.md"), `${relative}\n`);
    yield* run(folder, "add", ".");
    yield* run(folder, "commit", "-m", "initial");
    return folder;
  });
  const worktrees = (folder: string) =>
    run(folder, "worktree", "list", "--porcelain").pipe(
      Effect.map((listed) => listed.split("\n").filter((line) => line.startsWith("worktree "))),
    );
  const plannedPaths = (repositories: ReadonlyArray<{ readonly path: string }>) =>
    taskFolders
      .plan({ projectId, repositories })
      .pipe(Effect.map((plan) => plan?.repositories.map((repository) => repository.path)));
  const refusal = (repositories: ReadonlyArray<{ readonly path: string }>) =>
    taskFolders.plan({ projectId, repositories }).pipe(
      Effect.flip,
      Effect.map((error) => error.detail),
    );
  return {
    fileSystem,
    path,
    tmp,
    run,
    repository,
    worktrees,
    taskFolders,
    plannedPaths,
    refusal,
  };
});

it.live("checks another project's repository out beside the project on the thread's branch", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, run, repository, worktrees, taskFolders } = yield* fixture;
      const main = yield* repository("devroot/t3code");
      const vault = yield* repository("devroot/vault");
      yield* repository("devroot/unpicked");
      state.workspaceRoot = main;
      state.otherProjectRoots = [vault];

      const plan = yield* taskFolders.plan({ projectId, repositories: [{ path: vault }] });
      const { taskFolder } = yield* taskFolders.create({
        plan: plan!,
        branch: "feature",
        projectStart: { refName: "main", baseRefName: "main" },
        startFromOrigin: false,
        projectCommands: "permitted",
      });
      const root = taskFolder.root;

      assert.deepEqual((yield* fileSystem.readDirectory(root)).toSorted(), ["t3code", "vault"]);
      for (const checkout of ["t3code", "vault"]) {
        assert.equal(yield* run(path.join(root, checkout), "branch", "--show-current"), "feature");
      }
      assert.deepEqual(taskFolder.repositories, [
        { name: `Other ${vault}`, repositoryPath: vault, worktreePath: path.join(root, "vault") },
      ]);

      yield* taskFolders.remove({ root, force: false, forget: true, projectCommands: "permitted" });
      assert.isFalse(yield* fileSystem.exists(root));
      assert.deepEqual(yield* worktrees(main), [`worktree ${main}`]);
      assert.deepEqual(yield* worktrees(vault), [`worktree ${vault}`]);
    }),
  ),
);

it.live("refuses a repository no project owns and a project that is not a repository", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, repository, refusal } = yield* fixture;
      state.workspaceRoot = yield* repository("devroot/t3code");
      const stray = yield* repository("devroot/stray");
      const notes = path.join(tmp, "devroot/notes");
      yield* fileSystem.makeDirectory(notes, { recursive: true });
      state.otherProjectRoots = [notes];
      assert.include(yield* refusal([{ path: stray }]), "is not a tracked folder");
      assert.include(yield* refusal([{ path: notes }]), "is not a Git repository");
    }),
  ),
);

it.live("gives each repository one worktree however it is spelled", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, repository, plannedPaths, refusal } = yield* fixture;
      const shop = path.join(tmp, "shop");
      const api = yield* repository("shop/api");
      const vault = yield* repository("vault");
      const link = (target: string, name: string) =>
        fileSystem.symlink(target, path.join(tmp, name)).pipe(Effect.as(path.join(tmp, name)));
      const [shopLink, apiLink, vaultLink] = yield* Effect.all([
        link(shop, "shop-link"),
        link(api, "api-link"),
        link(vault, "vault-link"),
      ]);
      state.workspaceRoot = shop;
      state.trackedFolders = [{ name: "api", path: api }];
      state.otherProjectRoots = [api, vault];

      assert.deepEqual(yield* plannedPaths([{ path: vaultLink }]), [vault]);
      assert.deepEqual(
        yield* plannedPaths([
          { path: vault },
          { path: vaultLink },
          { path: api },
          { path: apiLink },
        ]),
        [vault, api],
      );
      assert.equal(yield* refusal([{ path: shopLink }]), yield* refusal([{ path: shop }]));
    }),
  ),
);

it.live("refuses another project's repository where the project lays out its own folder", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, repository, refusal } = yield* fixture;
      const main = yield* repository("devroot/t3code");
      const vault = yield* repository("devroot/vault");
      yield* fileSystem.writeFileString(
        path.join(main, "t3.json"),
        JSON.stringify({ worktreeLayout: { create: "true" } }),
      );
      state.workspaceRoot = main;
      state.otherProjectRoots = [vault];
      assert.include(yield* refusal([{ path: vault }]), "cannot check out repositories");
    }),
  ),
);

it.live("checks out another project inside a plain project folder instead of linking to it", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run, repository, taskFolders } = yield* fixture;
      const shop = path.join(tmp, "shop");
      const inner = yield* repository("shop/deep/inner");
      yield* fileSystem.writeFileString(
        path.join(shop, "t3.json"),
        JSON.stringify({ ignoreRepositories: ["deep"] }),
      );
      state.workspaceRoot = shop;
      state.otherProjectRoots = [inner];

      const plan = yield* taskFolders.plan({ projectId, repositories: [{ path: inner }] });
      const { taskFolder } = yield* taskFolders.create({
        plan: plan!,
        branch: "feature",
        projectStart: { refName: "main", baseRefName: "main" },
        startFromOrigin: false,
        projectCommands: "permitted",
      });
      const checkout = path.join(taskFolder.root, "deep", "inner");
      assert.equal(yield* run(checkout, "branch", "--show-current"), "feature");
      assert.equal(yield* run(inner, "branch", "--show-current"), "main");
    }),
  ),
);
