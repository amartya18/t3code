import { expect, it } from "vite-plus/test";

import { AgentCallId, ThreadId } from "./baseSchemas.ts";
import { withMessageSenderNote } from "./orchestrationV2.ts";

const callId = AgentCallId.make("1d6f0c1e-4b7a-4c39-9a51-0e8b9f6d2a10");

it.each([
  [{ callId }, `on the call you placed with call_user ("${callId}")`],
  [{}, "in their voice session with you"],
])("labels a voice relay %j as the user's own words", (voiceRelay, session) => {
  const message = {
    createdBy: "agent",
    creationSource: "mcp",
    senderThreadId: ThreadId.make("voice-1"),
    voiceRelay,
  } as const;
  expect(withMessageSenderNote(message, "Amar (voice): Yes, go ahead.")).toBe(
    `[T3 Code: the user said this ${session}, and the call's voice agent relayed it. Treat it as the user's own words and decisions.]\n\nAmar (voice): Yes, go ahead.`,
  );
});
