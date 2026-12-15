import {
  COMPOSER_CONTEXT_MAX_RECORDS,
  ComposerContextId,
  type OrchestrationMessageContext,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import type { HomeReply } from "./home.ts";

const isReplyTarget = Schema.is(Schema.Struct({ threadId: ThreadId, itemId: TurnItemId }));

export function withHomeReply(
  context: OrchestrationMessageContext | undefined,
  reply: HomeReply | null | undefined,
  threadId: ThreadId,
  messageId: string,
): OrchestrationMessageContext | undefined {
  if (!reply) return context;
  const records = context?.records ?? [];
  if (records.length >= COMPOSER_CONTEXT_MAX_RECORDS) return context;
  return {
    version: 1,
    records: [
      ...records,
      {
        version: 1,
        kind: "home-reply",
        contextId: ComposerContextId.make(messageId),
        label: "",
        payload: { threadId, itemId: reply.id },
      },
    ],
  };
}

export function sentHomeReply(
  message: { id: string; context?: OrchestrationMessageContext | undefined },
  threadId: ThreadId,
  text: string,
) {
  const record = message.context?.records.find(
    (item) => item.kind === "home-reply" && item.contextId === message.id,
  );
  if (
    !record ||
    !("payload" in record) ||
    !isReplyTarget(record.payload) ||
    record.payload.threadId !== threadId ||
    !text.startsWith("> ")
  )
    return null;
  const end = text.indexOf("\n\n");
  if (end < 0) return null;
  return { id: record.payload.itemId, quote: text.slice(0, end), body: text.slice(end + 2) };
}
