import { sign as signApplication, type SignOptions } from "@electron/osx-sign";
import { Effect, Schedule, Schema } from "effect";

// V8 code cache files are data that the app bundle's seal already covers. osx-sign signs them only
// because they look binary, and each one costs a request to Apple's timestamp server.
const compileCacheFile = /\/Contents\/Resources\/server-compile-cache\//;
// Match codesign's own messages, not the `--timestamp` flag echoed in every failure.
const timestampFailure = /timestamp was expected|timestamp service is not available/i;

class MacSigningError extends Schema.TaggedError<MacSigningError>()("MacSigningError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return String(this.cause);
  }
}

export default function sign(options: SignOptions): Promise<void> {
  const ignored = options.ignore === undefined ? [] : [options.ignore].flat();
  const ignore = (file: string) =>
    compileCacheFile.test(file) ||
    ignored.some((rule) => (typeof rule === "function" ? rule(file) : file.match(rule)));
  return Effect.runPromise(
    Effect.tryPromise({
      try: () => signApplication({ ...options, ignore, batchCodesignCalls: true }),
      catch: (cause) => new MacSigningError({ cause }),
    }).pipe(
      // Apple's timestamp server fails now and then. Signing again with --force is safe.
      Effect.retry({
        schedule: Schedule.exponential("30 seconds"),
        times: 2,
        while: (error) => timestampFailure.test(error.message),
      }),
    ),
  );
}
