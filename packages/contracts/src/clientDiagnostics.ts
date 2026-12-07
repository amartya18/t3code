import * as Schema from "effect/Schema";

/** One crash or diagnostic report a device collected, such as an iOS MetricKit payload. */
export const ClientDiagnosticSubmitInput = Schema.Struct({
  json: Schema.String.check(Schema.isMaxLength(2 * 1024 * 1024)),
});
export type ClientDiagnosticSubmitInput = typeof ClientDiagnosticSubmitInput.Type;

export class ClientDiagnosticSubmitError extends Schema.TaggedError<ClientDiagnosticSubmitError>()(
  "ClientDiagnosticSubmitError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The server could not save the diagnostic report.";
  }
}
