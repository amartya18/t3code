import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";

/**
 * Ends a voice call's turn once its message reaches Home, so nothing is spoken after the send.
 * The phone rings for it, and Opus still wrote "Sent." whatever the instructions or the tool
 * result told it.
 */
export const endVoiceTurnAfterHomeSend = (isVoiceThread: () => boolean) => {
  const hook: HookCallback = async () => (isVoiceThread() ? { continue: false } : {});
  return { matcher: "mcp__t3-code__t3_home_send", hooks: [hook] };
};
