import type { HomeChildAttention } from "@t3tools/client-runtime/state/home-children";

import type { ThreadListV2Status } from "../threads/threadListV2";

export function resolveHomeRowStatus(
  own: ThreadListV2Status,
  child: HomeChildAttention | null,
): ThreadListV2Status {
  if (own === "approval" || own === "input") return own;
  if (child === "approval") return "approval";
  if (child === "question") return "input";
  if (own === "request" || own === "working") return own;
  if (child === "working") return "working";
  return own;
}
