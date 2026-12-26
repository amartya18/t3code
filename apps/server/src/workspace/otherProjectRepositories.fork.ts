import { TaskFolderError } from "@t3tools/contracts/workspaceFolders";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";

interface ClassifiedFolder {
  readonly name: string;
  readonly path: string;
  readonly git: boolean;
  readonly submodule: boolean;
  readonly discovered: boolean;
}

export const makeOtherProjectRepositories = Effect.fnUntraced(function* (
  isRepository: (folder: string) => Effect.Effect<boolean>,
  isSubmodule: (folder: string) => Effect.Effect<boolean>,
  worktreeLayout: (projectRoot: string) => Effect.Effect<{ readonly create?: string } | null>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const real = (target: string) =>
    fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => target));
  const activeProject = (workspaceRoot: string) =>
    projects.findActiveByWorkspaceRoot(workspaceRoot).pipe(
      Effect.mapError(
        (cause) =>
          new TaskFolderError({
            operation: "plan",
            detail: "Couldn't load projects",
            cause,
          }),
      ),
    );

  return Effect.fn("TaskFolders.otherProjectRepositories")(function* (
    projectRoot: string,
    repositories: ReadonlyArray<{ readonly path: string }> | undefined,
    ownFolders: ReadonlyArray<ClassifiedFolder>,
  ) {
    if (repositories === undefined || repositories.length === 0)
      return { classified: ownFolders, requests: repositories ?? [] };
    const firstSpelling = new Map<string, string>();
    for (const folder of [projectRoot, ...ownFolders.map((entry) => entry.path)]) {
      const key = yield* real(folder);
      if (!firstSpelling.has(key)) firstSpelling.set(key, folder);
    }
    const requests: Array<{ readonly path: string }> = [];
    const extras: Array<ClassifiedFolder> = [];
    for (const entry of repositories) {
      const requestedPath = path.resolve(entry.path);
      if (ownFolders.some((folder) => folder.path === requestedPath)) {
        requests.push(entry);
        continue;
      }
      const realPath = yield* real(requestedPath);
      const first = firstSpelling.get(realPath);
      if (first !== undefined) {
        requests.push({ path: first });
        continue;
      }
      const asSpelled = yield* activeProject(requestedPath);
      const project = Option.isSome(asSpelled) ? asSpelled : yield* activeProject(realPath);
      if (Option.isNone(project)) {
        requests.push(entry);
        continue;
      }
      const root = path.resolve(project.value.workspaceRoot);
      firstSpelling.set(realPath, root);
      extras.push({
        name: project.value.title || path.basename(root),
        path: root,
        git: yield* isRepository(realPath),
        submodule: yield* isSubmodule(realPath),
        discovered: false,
      });
      requests.push({ path: root });
    }
    const checkedOut = extras.filter((extra) => extra.git && !extra.submodule);
    if (checkedOut.length > 0 && (yield* worktreeLayout(projectRoot))?.create !== undefined) {
      return yield* new TaskFolderError({
        operation: "plan",
        detail: `Can't include ${checkedOut.map((extra) => extra.name).join(", ")}: this project uses a custom worktree command.`,
      });
    }
    return { classified: [...ownFolders, ...extras], requests };
  });
});
