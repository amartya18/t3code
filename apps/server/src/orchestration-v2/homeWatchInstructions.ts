import { isHomeLaunchedThreadId } from "@t3tools/contracts/home";
import { type OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";

const HOME_WATCH_INSTRUCTIONS =
  '[T3 Code: Home watches this thread. T3 automatically reports completion, failure, questions and approval requests to Home. "Report back to Home" means put the result in your final reply here. Do not send Home routine progress or a separate summary. Reserve t3_home_send for urgent news that cannot wait for the report. When you need a secret, sign-in code or link from the user, call request_secret yourself; Home shows its card to the user. Honor explicit user requests for direct messages, including requests relayed by Home.]';

export function withHomeWatchInstructions(
  message: Pick<OrchestrationV2ConversationMessage, "threadId" | "notification" | "voiceRelay">,
  text: string,
): string {
  if (!isHomeLaunchedThreadId(message.threadId) || message.notification || message.voiceRelay) {
    return text;
  }
  return text === "" ? HOME_WATCH_INSTRUCTIONS : `${text}\n\n${HOME_WATCH_INSTRUCTIONS}`;
}
