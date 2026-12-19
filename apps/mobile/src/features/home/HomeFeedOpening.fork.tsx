import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";

import type { CompactEditorMeasurement } from "../../components/ComposerSurface";
import { type HomeFeedJump, MAX_HOME_OPENING_ROWS } from "../threads/thread-feed-scroll-position";

export interface HomeFeedViewport {
  readonly jump?: HomeFeedJump & { readonly precedingRows: number };
  readonly tailStart: number;
  readonly height: number;
  readonly visibleRows: number;
  readonly overlayHeight?: number;
  readonly editor?: CompactEditorMeasurement;
}

export function HomeFeedOpening(props: {
  readonly length: number;
  readonly viewport: HomeFeedViewport;
  readonly anchor: { index: number; viewOffset: number } | undefined;
  readonly left: number;
  readonly right: number;
  readonly bottom: SharedValue<number>;
  readonly footer: ReactNode;
  readonly renderRow: (index: number) => ReactNode;
}) {
  const { anchor, bottom, length, viewport } = props;
  const endStyle = useAnimatedStyle(() => ({ bottom: bottom.get() }));
  const count = Math.min(
    MAX_HOME_OPENING_ROWS,
    Math.max(viewport.visibleRows + 2, anchor ? 0 : length - viewport.tailStart),
  );
  const start = anchor?.index ?? Math.max(0, length - count);
  const before =
    anchor && anchor.viewOffset > 0
      ? Math.min(start, viewport.jump?.precedingRows ?? 0, count - 1)
      : 0;
  const end = Math.min(length, start + count - before);
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      style={[StyleSheet.absoluteFill, { overflow: "hidden" }]}
    >
      <Animated.View
        style={[
          { position: "absolute", left: props.left, right: props.right },
          anchor ? { top: anchor.viewOffset } : endStyle,
        ]}
      >
        {before > 0 ? (
          <View style={{ position: "absolute", bottom: "100%", left: 0, right: 0 }}>
            {Array.from({ length: before }, (_, i) => props.renderRow(start - before + i))}
          </View>
        ) : null}
        {Array.from({ length: end - start }, (_, i) => props.renderRow(start + i))}
        {end === length ? props.footer : null}
      </Animated.View>
    </View>
  );
}
