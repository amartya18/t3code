import * as Schema from "effect/Schema";

import { EnvironmentId, RuntimeRequestId, ThreadId, TurnItemId } from "./baseSchemas.ts";

export const HomeNoticeQuestion = Schema.Struct({
  id: Schema.String,
  options: Schema.Array(
    Schema.Struct({ label: Schema.String, value: Schema.optional(Schema.String) }),
  ),
});
export type HomeNoticeQuestion = typeof HomeNoticeQuestion.Type;

/**
 * The source of a notice the Orchestrator hands Main, Home's thread: which thread it is about,
 * so Main can show an ask, a failure or a result in place.
 */
export const HomeNoticeNotificationSource = Schema.Struct({
  kind: Schema.Literal("home"),
  notice: Schema.Literals(["ask", "failure", "result"]),
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: Schema.String,
  /** An ask as the thread asked it, or a failure or result in a line or two. */
  text: Schema.optional(Schema.String),
  requestId: Schema.optional(RuntimeRequestId),
  /** The request's card in its thread, which says whether it is still open. Set when the thread is on Home's environment. */
  requestItemId: Schema.optional(TurnItemId),
  /** A question request's questions, when the thread is on Home's environment. */
  questions: Schema.optional(Schema.Array(HomeNoticeQuestion)),
  approval: Schema.optional(Schema.Boolean),
});
export type HomeNoticeNotificationSource = typeof HomeNoticeNotificationSource.Type;
