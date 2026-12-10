import { T3_PROJECT_FILE_NAME, TaskFolderError } from "@t3tools/contracts";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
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
}

export const makeOtherProjectRepositories = Effect.fnUntraced(function* (
  isRepository: (folder: string) => Effect.Effect<boolean>,
  isSubmodule: (folder: string) => Effect.Effect<boolean>,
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
            detail: "Could not read the projects",
            cause,
          }),
      ),
    );
  const laysOutOwnFolder = (projectRoot: string) =>
    fileSystem.readFileString(path.join(projectRoot, T3_PROJECT_FILE_NAME)).pipe(
      Effect.map((text) => parseT3ProjectFile(text)?.worktreeLayout?.create !== undefined),
      Effect.orElseSucceed(() => false),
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
      });
      requests.push({ path: root });
    }
    const checkedOut = extras.filter((extra) => extra.git && !extra.submodule);
    if (checkedOut.length > 0 && (yield* laysOutOwnFolder(projectRoot))) {
      return yield* new TaskFolderError({
        operation: "plan",
        detail: `This project lays out its worktrees with its own command, which cannot check out repositories of other projects (${checkedOut.map((extra) => extra.name).join(", ")}).`,
      });
    }
    return { classified: [...ownFolders, ...extras], requests };
  });
});
