import {
  homeReplyText,
  type HomeReply,
  type SentHomeReply,
} from "@t3tools/client-runtime/state/home";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useId, useState, type ReactNode } from "react";
import {
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type ColorValue,
  type LayoutChangeEvent,
} from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import type { NativeMarkdownTextStyle } from "../../native/SelectableMarkdownText.types";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";

export const homeAssistantBubble =
  "mb-2 max-w-[88%] self-start rounded-[20px] rounded-bl-md border border-border bg-subtle-strong px-3.5 py-2.5";

export function HomeSentQuote(props: {
  threadKey: string;
  reply: SentHomeReply;
  textStyle: NativeMarkdownTextStyle;
  bubbleColor: ColorValue;
  toggleLabelColor?: ColorValue | undefined;
  expanded: boolean;
  onToggle: () => void;
  children: (text: string) => ReactNode;
}) {
  const { reply } = props;
  const gt = useGT();
  const gradientId = `home-quote-fade-${useId().replaceAll(":", "")}`;
  const [overflows, setOverflows] = useState(false);
  const lineHeight = props.textStyle.lineHeight * useWindowDimensions().fontScale;
  const clipped = overflows && !props.expanded;
  const toggle = (
    <Text
      className="font-t3-medium text-xs text-user-bubble-foreground-muted"
      style={props.toggleLabelColor ? { color: props.toggleLabelColor } : undefined}
    >
      {props.expanded ? gt`Show less` : gt`Show more`}
    </Text>
  );
  return (
    <View style={clipped ? { minWidth: 192 } : undefined}>
      <Pressable
        accessibilityRole="button"
        className="border-l-2 pl-3 active:opacity-70"
        style={{ borderColor: props.textStyle.quoteMarkerColor }}
        onTouchStart={(event) => event.stopPropagation()}
        onPress={() => requestThreadMessageJump(props.threadKey, MessageId.make(reply.id))}
      >
        {reply.title ? (
          <Text
            numberOfLines={1}
            className="font-t3-medium"
            style={{
              color: props.textStyle.color,
              fontSize: props.textStyle.fontSize,
              lineHeight: props.textStyle.lineHeight,
            }}
          >
            {reply.title}
          </Text>
        ) : null}
        {/* overflow "scroll" clips the box without capping the child, so onLayout sees its full height. */}
        <View
          style={props.expanded ? undefined : { maxHeight: lineHeight * 2, overflow: "scroll" }}
        >
          <View
            onLayout={(event: LayoutChangeEvent) =>
              setOverflows(event.nativeEvent.layout.height > lineHeight * 2 + 1)
            }
          >
            {props.children(props.expanded ? reply.quote : reply.collapsedQuote)}
          </View>
        </View>
      </Pressable>
      {clipped ? (
        <View
          className="absolute right-0 flex-row"
          pointerEvents="box-none"
          style={{ bottom: -12, paddingVertical: 12 }}
        >
          <Svg width={56} height={lineHeight} pointerEvents="none">
            <Defs>
              <LinearGradient id={gradientId} x1="0%" x2="100%" y1="0%" y2="0%">
                <Stop offset={0} stopColor={props.bubbleColor} stopOpacity={0} />
                <Stop offset={1} stopColor={props.bubbleColor} stopOpacity={1} />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
          </Svg>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: false }}
            hitSlop={12}
            className="justify-center pl-1 active:opacity-70"
            style={{ backgroundColor: props.bubbleColor }}
            onPress={props.onToggle}
          >
            {toggle}
          </Pressable>
        </View>
      ) : null}
      {props.expanded ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: true }}
          className="mt-1.5 min-h-11 items-end justify-center active:opacity-70"
          onPress={props.onToggle}
        >
          {toggle}
        </Pressable>
      ) : null}
    </View>
  );
}

export function HomeReplyGesture(props: {
  target: HomeReply;
  onReply: (target: HomeReply) => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const { target, onReply } = props;
  const reply = () => onReply(target);
  const offset = useSharedValue(0);
  const gesture = usePanGesture({
    activeOffsetX: 12,
    failOffsetY: [-12, 12],
    onUpdate: (event) => {
      offset.set(Math.min(34, Math.max(0, event.translationX * 0.5)));
    },
    onDeactivate: (event) => {
      offset.set(withTiming(0, { duration: 150 }));
      if (!event.canceled && event.translationX >= 55 && Math.abs(event.translationY) < 30)
        runOnJS(reply)();
    },
  });
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }));
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View collapsable={false} style={style}>
        <Menu
          shouldOpenOnLongPress
          actions={[
            { id: "reply", title: gt`Reply`, image: "arrowshape.turn.up.left" },
            { id: "copy", title: gt`Copy`, image: "doc.on.doc" },
          ]}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "reply") reply();
            if (nativeEvent.event === "copy") copyTextWithHaptic(target.text);
          }}
        >
          <Pressable accessible={false}>
            {props.children}
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={gt`Reply to ${{ message: target.text }}`}
              accessibilityActions={[{ name: "activate", label: gt`Reply` }]}
              onAccessibilityAction={({ nativeEvent }) => {
                if (nativeEvent.actionName === "activate") reply();
              }}
              pointerEvents="none"
              style={StyleSheet.absoluteFill}
            />
          </Pressable>
        </Menu>
      </Animated.View>
    </GestureDetector>
  );
}

export function HomeReplyPreview(props: {
  threadKey: string;
  reply: HomeReply;
  onCancel: () => void;
}) {
  const gt = useGT();
  const { threadKey, reply } = props;
  return (
    <View className="mx-4 mb-2 flex-row items-center rounded-2xl bg-subtle pl-3">
      <Pressable
        accessibilityRole="button"
        className="flex-1 gap-0.5 py-2 active:opacity-60"
        onPress={() => requestThreadMessageJump(threadKey, MessageId.make(reply.id))}
      >
        <Text className="font-t3-medium text-[13px] text-foreground" numberOfLines={1}>
          {gt`Replying to ${{ name: reply.title }}`}
        </Text>
        <Text className="text-[13px] text-foreground-muted" numberOfLines={2}>
          {homeReplyText(reply)}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Cancel reply`}
        className="size-11 items-center justify-center active:opacity-60"
        onPress={props.onCancel}
      >
        <SymbolView name="xmark" size={13} tintColorClassName="accent-foreground-muted" />
      </Pressable>
    </View>
  );
}
