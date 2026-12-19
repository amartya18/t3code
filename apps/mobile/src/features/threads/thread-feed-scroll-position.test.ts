import { MessageId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  homeFeedTailStart,
  resolveThreadFeedReflowAnchor,
  resolveThreadFeedSubmissionAnchor,
  resolveThreadWorkGroupInitialScroll,
  threadReadingPosition,
  visibleHomeJump,
} from "./thread-feed-scroll-position";

it("keeps the quoted source below the header when earlier history arrives", () => {
  const messageId = MessageId.make("trim-proof");
  const jump = { messageId, expandedRunId: RunId.make("proof:steer:matte") };
  const rows = [{ id: "matte" }, { id: messageId }, { id: "final" }];
  const state = {
    start: 0,
    end: 2,
    indexByKey: (id: string) => rows.findIndex((row) => row.id === id),
  };
  expect(visibleHomeJump(state, jump)).toEqual({ ...jump, precedingRows: 1 });
  const position = threadReadingPosition({ key: messageId, offset: -226 }, 4250, undefined);
  expect(resolveThreadWorkGroupInitialScroll(rows, position)).toEqual({
    index: 1,
    viewOffset: 226,
  });
  const hydrated = [...Array.from({ length: 28 }, (_, i) => ({ id: String(i) })), ...rows];
  expect(resolveThreadWorkGroupInitialScroll(hydrated, position)).toEqual({
    index: 29,
    viewOffset: 226,
  });
  expect(visibleHomeJump({ ...state, start: 2 }, jump)).toBeUndefined();
  expect(visibleHomeJump({ ...state, indexByKey: () => undefined }, jump)).toBeUndefined();
});

it("covers the bottom after sending from a taller passage", () => {
  const data = [...Array<number>(22).fill(160), 208, 54, 62, 54, 116, 54, 62, 54];
  const start = homeFeedTailStart({
    data,
    scrollLength: 620,
    sizeAtIndex: (index) => data[index]!,
  });
  expect(start).toBe(22);
  const withReply = [...data, 62, 54];
  expect(withReply.slice(start).reduce((height, row) => height + row, 0)).toBeGreaterThanOrEqual(
    620,
  );
});

it.each([1 / 3, 1 / 2])(
  "keeps a fractional reading position across returns with %f pt rounding",
  (rounding) => {
    const first = { key: "row-13", offset: 42 + 2 / 3 };
    let position = threadReadingPosition(first, 1200, undefined);
    for (let trip = 0; trip < 10; trip++) {
      const rounded = { key: first.key, offset: position.offsetWithinRow - rounding };
      position = threadReadingPosition(rounded, 1200, position);
    }
    expect(position.offsetWithinRow).toBe(first.offset);
  },
);

it("keeps fractional movement after a user scroll or a change of row", () => {
  const restored = { rowId: "a", offsetWithinRow: 42, scrollOffset: 1200 };
  const first = { key: "a", offset: 42.5 };
  expect(threadReadingPosition(first, 1200.5, undefined).offsetWithinRow).toBe(first.offset);
  expect(threadReadingPosition({ ...first, key: "b" }, 1500, restored).offsetWithinRow).toBe(
    first.offset,
  );
});

it("saves movement within a long reply even when the list scrolls programmatically", () => {
  const restored = { rowId: "reply", offsetWithinRow: 42, scrollOffset: 1200 };
  const first = { key: "reply", offset: 642.5 };
  expect(threadReadingPosition(first, 1800.5, restored).offsetWithinRow).toBe(first.offset);
});

describe("resolveThreadFeedSubmissionAnchor", () => {
  it("anchors the first user message in a thread", () => {
    expect(
      resolveThreadFeedSubmissionAnchor({
        currentAnchorMessageId: null,
        submittedMessageId: "first-message",
        hasStartedTurn: false,
        hasUserMessage: false,
        deliveryDeferred: false,
        queuedMessageCount: 0,
      }),
    ).toBe("first-message");
  });

  // regression: #7897 stop pushing follow-up messages to the top
  it("does not anchor a thread that has already started a turn", () => {
    expect(
      resolveThreadFeedSubmissionAnchor({
        currentAnchorMessageId: null,
        submittedMessageId: "second-message",
        hasStartedTurn: true,
        hasUserMessage: false,
        deliveryDeferred: false,
        queuedMessageCount: 0,
      }),
    ).toBeNull();
  });
});

describe("resolveThreadFeedReflowAnchor", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const positions = [0, 100, 2100];
  const sizes = [100, 2000, 50];
  const state = {
    start: 0,
    end: 2,
    positionAtIndex: (index: number) => positions[index]!,
    sizeAtIndex: (index: number) => sizes[index]!,
  };

  // regression: #45206 width changes anchor the passage under the reading line, not a row's top
  it("anchors the reading line's place inside a long row whose top is off screen", () => {
    expect(resolveThreadFeedReflowAnchor(rows, state, 1600)).toEqual({
      key: "b",
      ratio: 0.75,
      size: 2000,
    });
  });

  it("finds no anchor when the reading line is past the visible rows", () => {
    expect(resolveThreadFeedReflowAnchor(rows, state, 2150)).toBeUndefined();
  });
});
