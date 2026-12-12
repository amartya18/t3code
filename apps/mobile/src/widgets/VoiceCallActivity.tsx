import { Button, HStack, Image, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import {
  activityBackgroundTint,
  buttonStyle,
  controlSize,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  monospacedDigit,
  multilineTextAlignment,
  padding,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import {
  createLiveActivity,
  type LiveActivityComponent,
  type LiveActivityLayout,
} from "expo-widgets";

/** The widget extension has no catalogs, so the app passes its copy already translated. */
export interface VoiceCallActivityProps {
  readonly name: string;
  readonly liveAtMs: number | null;
  readonly endLabel: string;
}

type LiveActivityEnvironment = Parameters<LiveActivityComponent<VoiceCallActivityProps>>[1];

// Widget serialization excludes module helpers and constants; keep everything inside.
function VoiceCallActivity(
  props: VoiceCallActivityProps,
  environment: LiveActivityEnvironment,
): LiveActivityLayout {
  "widget";

  const red = "#ff3b30";
  const green = environment.isLuminanceReduced ? "#8e8e93" : "#34c759";
  const primary = { type: "hierarchical", style: "primary" } as const;
  const secondary = { type: "hierarchical", style: "secondary" } as const;

  type Foreground = Parameters<typeof foregroundStyle>[0];
  type Side = "leading" | "trailing";
  const renderTimer = (size: number, width: number, color: Foreground, side: Side) =>
    props.liveAtMs === null ? null : (
      <Text
        date={new Date(props.liveAtMs)}
        dateStyle="timer"
        modifiers={[
          font({ weight: "semibold", size }),
          foregroundStyle(color),
          monospacedDigit(),
          multilineTextAlignment(side),
          frame({ width, alignment: side }),
        ]}
      />
    );
  const renderName = (size: number) => (
    <Text modifiers={[font({ weight: "semibold", size }), foregroundStyle(primary), lineLimit(1)]}>
      {props.name}
    </Text>
  );
  const renderEnd = () => (
    <Button
      role="destructive"
      label={props.endLabel}
      systemImage="phone.down.fill"
      modifiers={[buttonStyle("borderedProminent"), tint(red), controlSize("large")]}
    />
  );

  return {
    banner: (
      <HStack
        spacing={12}
        alignment="center"
        modifiers={[
          padding({ horizontal: 16, vertical: 14 }),
          activityBackgroundTint(environment.isLiquidGlassAvailable ? "clear" : null),
        ]}
      >
        <Image systemName="waveform" size={22} color={green} />
        <VStack alignment="leading" spacing={2}>
          {renderName(16)}
          {renderTimer(14, 72, secondary, "leading")}
        </VStack>
        <Spacer minLength={8} />
        {renderEnd()}
      </HStack>
    ),
    compactLeading: (
      <HStack modifiers={[padding({ leading: 2 })]}>
        <Image systemName="waveform" size={15} color={green} />
      </HStack>
    ),
    compactTrailing: renderTimer(13, 44, green, "trailing"),
    minimal: <Image systemName="waveform" size={14} color={green} />,
    expandedLeading: (
      <HStack spacing={6} alignment="center" modifiers={[padding({ leading: 6, vertical: 4 })]}>
        <Image systemName="waveform" size={16} color={green} />
        {renderName(15)}
      </HStack>
    ),
    expandedCenter: null,
    expandedTrailing: (
      <HStack modifiers={[padding({ trailing: 6, vertical: 4 })]}>
        {renderTimer(15, 72, primary, "trailing")}
      </HStack>
    ),
    expandedBottom: (
      <HStack modifiers={[padding({ horizontal: 8, vertical: 4 })]}>
        <Spacer />
        {renderEnd()}
        <Spacer />
      </HStack>
    ),
  };
}

export default createLiveActivity<VoiceCallActivityProps>("VoiceCall", VoiceCallActivity);
