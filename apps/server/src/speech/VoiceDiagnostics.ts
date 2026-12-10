import type { VoiceCallFile } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Random from "effect/Random";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";

const KEPT_FOR = Duration.days(30);

/** Voice calls' logs and recordings, at `<stateDir>/voice-diagnostics/<threadId>/<file>`. */
export class VoiceDiagnostics extends Context.Service<
  VoiceDiagnostics,
  {
    readonly write: <E>(
      threadId: string,
      file: VoiceCallFile,
      data: Stream.Stream<Uint8Array, E>,
    ) => Effect.Effect<void, E | PlatformError.PlatformError>;
  }
>()("t3/speech/VoiceDiagnostics") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join((yield* ServerConfig.ServerConfig).stateDir, "voice-diagnostics");

  const deleteOldCalls = Effect.gen(function* () {
    const oldest = (yield* Clock.currentTimeMillis) - Duration.toMillis(KEPT_FOR);
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    for (const name of yield* fileSystem.readDirectory(directory)) {
      const call = path.join(directory, name);
      const { type, mtime } = yield* fileSystem.stat(call);
      if (type !== "Directory" || Option.isNone(mtime) || mtime.value.getTime() >= oldest) continue;
      yield* fileSystem.remove(call, { recursive: true, force: true });
    }
  }).pipe(
    Effect.catch((error) => Effect.logWarning("voice diagnostics cleanup failed", error)),
    Effect.withSpan("VoiceDiagnostics.deleteOldCalls"),
  );
  yield* Effect.forkScoped(deleteOldCalls);

  return VoiceDiagnostics.of({
    write: Effect.fn("VoiceDiagnostics.write")(function* (threadId, file, data) {
      const call = path.join(directory, threadId);
      yield* fileSystem.makeDirectory(call, { recursive: true });
      const partial = path.join(call, `${file}.${yield* Random.nextInt}`);
      yield* Stream.run(data, fileSystem.sink(partial)).pipe(
        Effect.onError(() => fileSystem.remove(partial, { force: true }).pipe(Effect.ignore)),
      );
      yield* fileSystem.rename(partial, path.join(call, file));
      yield* deleteOldCalls;
    }),
  });
});

export const layer = Layer.effect(VoiceDiagnostics, make);
