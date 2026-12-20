import { sign as signApplication, type SignOptions } from "@electron/osx-sign";
import { Effect, Schedule, Schema } from "effect";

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
  return Effect.runPromise(
    Effect.tryPromise({
      try: () => signApplication({ ...options, batchCodesignCalls: true }),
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
