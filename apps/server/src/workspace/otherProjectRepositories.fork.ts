import { TaskFolderError } from "@t3tools/contracts";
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

  return Effect.fn("TaskFolders.otherProjectRepositories")(function* (
    repositories: ReadonlyArray<{ readonly path: string }> | undefined,
    classified: ReadonlyArray<ClassifiedFolder>,
    projectRoot: string,
    layout: { readonly create?: string | undefined } | null,
  ) {
    const firstSpelling = new Map<string, string>();
    for (const folder of [projectRoot, ...classified.map((entry) => entry.path)]) {
      const key = yield* real(folder);
      if (!firstSpelling.has(key)) firstSpelling.set(key, folder);
    }
    const canonicalRequests: Array<{ readonly path: string }> = [];
    const extras: Array<ClassifiedFolder> = [];
    for (const entry of repositories ?? []) {
      const requestedPath = path.resolve(entry.path);
      if (classified.some((folder) => folder.path === requestedPath)) {
        canonicalRequests.push(entry);
        continue;
      }
      const realPath = yield* real(requestedPath);
      const first = firstSpelling.get(realPath);
      if (first === projectRoot) continue;
      if (first !== undefined) {
        canonicalRequests.push({ path: first });
        continue;
      }
      const asSpelled = yield* activeProject(requestedPath);
      const project = Option.isSome(asSpelled) ? asSpelled : yield* activeProject(realPath);
      if (
        Option.isNone(project) ||
        !(yield* isRepository(realPath)) ||
        (yield* isSubmodule(realPath))
      ) {
        canonicalRequests.push(entry);
        continue;
      }
      const root = path.resolve(project.value.workspaceRoot);
      firstSpelling.set(realPath, root);
      extras.push({
        name: project.value.title || path.basename(root),
        path: root,
        git: true,
        submodule: false,
      });
      canonicalRequests.push({ path: root });
    }
    if (extras.length > 0 && layout?.create !== undefined) {
      return yield* new TaskFolderError({
        operation: "plan",
        detail: `This project lays out its worktrees with its own command, which cannot check out repositories of other projects (${extras.map((extra) => extra.name).join(", ")}).`,
      });
    }
    return { canonicalRequests, extras, folders: [...classified, ...extras] };
  });
});
