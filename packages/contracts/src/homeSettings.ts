import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { EnvironmentId, ThreadId } from "./baseSchemas.ts";

/** A thread Home chose to watch. Threads Home launched are watched without one. */
export const HomeWatch = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type HomeWatch = typeof HomeWatch.Type;

/**
 * Home's state on its host. It lives in server settings so every client sees
 * it with the settings it already streams, but clients cannot patch it: only
 * the Home RPCs and Home's own tools change it.
 */
export const HomeSettings = Schema.Struct({
  /** The current Home thread. Null when Home is off. */
  threadId: Schema.NullOr(ThreadId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** The thread Home resumes when turned on here again. Null while Home is on. */
  parkedThreadId: Schema.NullOr(ThreadId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** Wake Home for every thread in the fleet, not only watched ones. */
  watchAll: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  watches: Schema.Array(HomeWatch).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /**
   * The Orchestrator behind Home, when on: it gets the watch reports and runs the
   * work, and Home's thread becomes Main, the chat the user talks in. Kept while
   * Home is off, so turning Home on again resumes it.
   */
  orchestratorThreadId: Schema.NullOr(ThreadId).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
});
export type HomeSettings = typeof HomeSettings.Type;

export const DEFAULT_HOME_SETTINGS: HomeSettings = {
  threadId: null,
  parkedThreadId: null,
  watchAll: false,
  watches: [],
  orchestratorThreadId: null,
};
