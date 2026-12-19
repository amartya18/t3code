import type { MessageId, RunId } from "@t3tools/contracts";
import type { LegendListRef } from "@legendapp/list/react-native";

export interface ThreadWorkGroupScrollPosition {
  readonly rowId: string;
  readonly offsetWithinRow: number;
  readonly scrollOffset: number;
}

export function resolveThreadWorkGroupInitialScroll(
  rows: ReadonlyArray<{ readonly id: string }>,
  position: ThreadWorkGroupScrollPosition | undefined,
) {
  const index = position ? rows.findIndex((row) => row.id === position.rowId) : -1;
  return index >= 0 && position ? { index, viewOffset: -position.offsetWithinRow } : undefined;
}

export interface HomeFeedJump {
  readonly messageId: MessageId;
  readonly expandedRunId: RunId | null;
}

export function visibleHomeJump(
  state: Pick<ReturnType<LegendListRef["getState"]>, "indexByKey" | "start" | "end">,
  jump: HomeFeedJump,
) {
  const index = state.indexByKey(jump.messageId);
  if (index === undefined || index < state.start || index > state.end) return undefined;
  return { ...jump, precedingRows: index - state.start };
}

export const MAX_HOME_OPENING_ROWS = 20;

export function homeFeedTailStart(
  state: Pick<ReturnType<LegendListRef["getState"]>, "data" | "scrollLength" | "sizeAtIndex">,
) {
  let start = state.data.length;
  const limit = Math.max(0, start - MAX_HOME_OPENING_ROWS);
  let remaining = state.scrollLength;
  while (start > limit && remaining > 0) {
    start--;
    remaining -= state.sizeAtIndex(start) ?? 0;
  }
  return start;
}

export function threadReadingPosition(
  first: { readonly key: string; readonly offset: number },
  scrollOffset: number,
  restored: ThreadWorkGroupScrollPosition | undefined,
): ThreadWorkGroupScrollPosition {
  return {
    rowId: first.key,
    offsetWithinRow:
      restored?.rowId === first.key && Math.abs(first.offset - restored.offsetWithinRow) < 1
        ? restored.offsetWithinRow
        : first.offset,
    scrollOffset,
  };
}

export function resolveThreadFeedSubmissionAnchor<AnchorId>(input: {
  readonly currentAnchorMessageId: AnchorId | null;
  readonly submittedMessageId: AnchorId;
  readonly hasStartedTurn: boolean;
  readonly hasUserMessage: boolean;
  readonly queuedMessageCount: number;
  readonly deliveryDeferred: boolean;
}): AnchorId | null {
  // Keeping the first message's anchor holds a short thread in place; a follow-up never anchors.
  if (input.currentAnchorMessageId !== null) {
    return input.currentAnchorMessageId;
  }

  if (input.deliveryDeferred || input.hasStartedTurn || input.hasUserMessage) {
    return null;
  }

  return input.queuedMessageCount > 0 ? null : input.submittedMessageId;
}

export interface ThreadFeedReflowAnchor {
  readonly key: string;
  /** How far into the row the reading line falls, as a fraction of its height. */
  readonly ratio: number;
  readonly size: number;
}

/** The visible row under the reading line (in item positions) and the line's place in it. */
export function resolveThreadFeedReflowAnchor(
  rows: ReadonlyArray<{ readonly id: string }>,
  state: Pick<
    ReturnType<LegendListRef["getState"]>,
    "start" | "end" | "positionAtIndex" | "sizeAtIndex"
  >,
  readingLine: number,
): ThreadFeedReflowAnchor | undefined {
  for (let index = state.start; index <= state.end; index++) {
    const row = rows[index];
    const position = state.positionAtIndex(index);
    const size = state.sizeAtIndex(index);
    if (!row || position === undefined || !size) continue;
    if (readingLine >= position && readingLine < position + size) {
      return { key: row.id, ratio: (readingLine - position) / size, size };
    }
  }
  return undefined;
}
