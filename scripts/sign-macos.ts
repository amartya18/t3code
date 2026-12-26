// oxlint-disable effecttsgo/node-builtin-import -- osx-sign calls `ignore` synchronously.
import * as NodeFS from "node:fs";

import { sign as signApplication, type SignOptions } from "@electron/osx-sign";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

// Match codesign's own messages, not the `--timestamp` flag echoed in every failure.
const timestampFailure = /timestamp was expected|timestamp service is not available/i;

class MacSigningError extends Schema.TaggedError<MacSigningError>()("MacSigningError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return String(this.cause);
  }
}

const DATA_DIRECTORIES = [
  "/Contents/Resources/server-compile-cache/",
  "/Contents/Resources/app.asar.unpacked/apps/server/dist/client/assets/",
];

// Thin and universal Mach-O magic numbers in either byte order.
const MACH_O_MAGICS = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca,
]);

function isMachO(file: string): boolean {
  const descriptor = NodeFS.openSync(file, "r");
  try {
    const magic = Buffer.alloc(4);
    return (
      NodeFS.readSync(descriptor, magic, 0, 4, 0) === 4 && MACH_O_MAGICS.has(magic.readUInt32BE())
    );
  } finally {
    NodeFS.closeSync(descriptor);
  }
}

// osx-sign gives every binary-looking file its own timestamped signature. The app's signature
// already seals its resources, so hundreds of data files only cost about 35s per build.
function isSealedDataFile(file: string): boolean {
  return DATA_DIRECTORIES.some((directory) => file.includes(directory)) && !isMachO(file);
}

export default function sign(options: SignOptions): Promise<void> {
  const { ignore } = options;
  return Effect.runPromise(
    Effect.tryPromise({
      try: () =>
        signApplication({
          ...options,
          batchCodesignCalls: true,
          ignore: (file) =>
            isSealedDataFile(file) ||
            (typeof ignore === "function"
              ? ignore(file)
              : [ignore ?? []].flat().some((pattern) => file.match(pattern) !== null)),
        }),
      catch: (cause) => new MacSigningError({ cause }),
    }).pipe(
      Effect.tapError((error) =>
        timestampFailure.test(error.message)
          ? Effect.logWarning("codesign could not get a timestamp from Apple")
          : Effect.void,
      ),
      // Apple's timestamp server fails now and then. Signing again with --force is safe.
      Effect.retry({
        schedule: Schedule.exponential("30 seconds"),
        times: 2,
        while: (error) => timestampFailure.test(error.message),
      }),
    ),
  );
}
