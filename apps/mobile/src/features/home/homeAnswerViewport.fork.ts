import type { LegendListRef } from "@legendapp/list/react-native";
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ViewInstance } from "react-native";
import { KeyboardController, KeyboardEvents } from "react-native-keyboard-controller";
import type { SharedValue } from "react-native-reanimated";

export function useHomeAnswerViewport(
  listRef: RefObject<LegendListRef | null>,
  headerHeight: number,
  composerCoverage: SharedValue<number>,
  keyboardOffset: number,
) {
  const viewport = useRef<ViewInstance>(null);
  const [editor, setEditor] = useState<ViewInstance | null>(null);
  const frame = useRef<number | null>(null);
  const reveal = useCallback(() => {
    if (!editor || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const list = listRef.current;
      const bounds = viewport.current?.getBoundingClientRect();
      const row = editor.getBoundingClientRect();
      if (!list || !bounds?.height || !row.height) return;
      const keyboard = Math.max(0, KeyboardController.state().height - keyboardOffset);
      const top = bounds.top + headerHeight;
      const bottom = bounds.bottom - composerCoverage.get() - keyboard;
      const delta =
        row.bottom > bottom || row.height > bottom - top
          ? row.bottom - bottom
          : Math.min(0, row.top - top);
      if (Math.abs(delta) >= 1) {
        void list.scrollToOffset({ offset: list.getState().scroll + delta, animated: false });
      }
    });
  }, [editor, listRef, headerHeight, composerCoverage, keyboardOffset]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal the focused row after the native keyboard and list settle
  useLayoutEffect(() => {
    if (!editor) return;
    reveal();
    const shown = KeyboardEvents.addListener("keyboardDidShow", reveal);
    const hidden = KeyboardEvents.addListener("keyboardDidHide", reveal);
    return () => {
      shown.remove();
      hidden.remove();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [editor, reveal]);

  return { viewport, editing: editor !== null, setEditor, reveal };
}

export type HomeAnswerViewport = ReturnType<typeof useHomeAnswerViewport>;

export function useHomeAnswerRow(setEditor?: HomeAnswerViewport["setEditor"]) {
  const row = useRef<ViewInstance>(null);
  const blur = useCallback(() => {
    const view = row.current;
    if (view) setEditor?.((current) => (current === view ? null : current));
  }, [setEditor]);
  const ref = useCallback(
    (view: ViewInstance | null) => {
      if (!view) blur();
      row.current = view;
    },
    [blur],
  );
  return { ref, onFocus: () => setEditor?.(row.current), onBlur: blur };
}
