import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";

const endTurn: HookCallback = async () => ({ continue: false });

/**
 * Ends a voice call's turn once its relay is sent, so nothing is spoken after the send. The phone
 * rings for it, and Opus still wrote "Sent." whatever the instructions or the tool result told it.
 */
export const endVoiceTurnAfterRelay = {
  matcher: "mcp__t3-code__t3_voice_relay",
  hooks: [endTurn],
};
