import { useNavigation } from "@react-navigation/native";
import type { VoiceGateModel } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { SliderRow, type SliderRowProps } from "../../components/ui/SliderRow";
import { groupByProvider } from "../../lib/modelOptions";
import {
  PARADEE_VOICES,
  VOICE_TUNING_RANGE,
  type ParadeeVoiceId,
  type VoiceTuning,
} from "./voiceEngine";
import { splitOlderModels, useVoiceModelOptions, withLowEffort } from "./voiceModels";
import { VoiceReasoningRow } from "./VoiceMenuRow";
import { saveVoiceSettings, useVoiceModeSettings } from "./voiceSettings";

const VOICE_NAMES: Record<ParadeeVoiceId, string> = {
  af_heart: "Heart",
  bf_isabella: "Isabella",
  am_puck: "Puck",
  bm_fable: "Fable",
};

const GATE_MODEL_NAMES: Record<VoiceGateModel, string> = {
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-haiku-4-5": "Haiku 4.5",
  "claude-haiku-5-5": "Haiku 5.5 (slow)",
};

/** A score slides as it is stored; a time is stored in ms and slides in seconds. */
function TuningRow(props: {
  readonly tuning: VoiceTuning;
  readonly setting: keyof VoiceTuning;
  readonly icon: SliderRowProps["icon"];
  readonly label: string;
  readonly step: number;
}) {
  const gt = useGT();
  const [dragged, setDragged] = useState<number | null>(null);
  const isScore = props.setting === "sendScore";
  const scale = isScore ? 1 : 1000;
  const { min, max } = VOICE_TUNING_RANGE[props.setting];
  const value = props.tuning[props.setting] / scale;
  const shown = (dragged ?? value).toFixed(2);
  return (
    <View className="border-t border-border-subtle">
      <SliderRow
        icon={props.icon}
        label={props.label}
        valueLabel={isScore ? shown : gt("{seconds} s", { seconds: shown })}
        min={min / scale}
        max={max / scale}
        step={props.step}
        value={value}
        onDrag={setDragged}
        onChange={(next) => {
          setDragged(null);
          void saveVoiceSettings({
            [props.setting]: isScore ? Math.round(next * 100) / 100 : Math.round(next * 1000),
          });
        }}
      />
    </View>
  );
}

/** Opened from the gear in the call and the pill; every change is saved for later sessions. */
export function VoiceSessionSheet() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const settings = useVoiceModeSettings();
  const [showOlder, setShowOlder] = useState(false);
  const { options, selected } = useVoiceModelOptions(settings, settings?.environmentId ?? null);
  const close = () => navigation.goBack();
  const title = gt("Session settings");
  const { current, older } = splitOlderModels(
    groupByProvider(options).find((group) =>
      group.models.some((option) => option.key === selected?.key),
    )?.models ?? options,
    selected?.key,
  );
  const models = showOlder ? [...current, ...older] : current;

  const content =
    settings === null ? null : (
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
        contentContainerClassName="gap-5 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
      >
        <View className="gap-2">
          <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
            {gt("Voice · {engine}", { engine: "Paradee" })}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {PARADEE_VOICES.map((voiceId) => (
              <Chip
                key={voiceId}
                icon="play"
                label={VOICE_NAMES[voiceId]}
                selected={voiceId === settings.voiceId}
                onPress={() => void saveVoiceSettings({ voiceId })}
              />
            ))}
          </View>
        </View>
        <ListSection footer={gt("Kept for your next sessions.")}>
          {models.map((option, index) => (
            <ListChoiceRow
              key={option.key}
              label={option.label}
              selected={option.key === selected?.key}
              separated={index > 0}
              onPress={() => void saveVoiceSettings({ modelSelection: withLowEffort(option) })}
            />
          ))}
          {older.length === 0 ? null : (
            <View className="border-t border-border-subtle">
              <ListActionRow
                label={showOlder ? gt("Hide older models") : gt("Show older models")}
                onPress={() => setShowOlder(!showOlder)}
              />
            </View>
          )}
          <VoiceReasoningRow model={selected} selection={settings.modelSelection} separated />
        </ListSection>
        {__DEV__ ? (
          <ListSection title={gt("Barge-in model (dev)")}>
            {Object.entries(GATE_MODEL_NAMES).map(([gateModel, label], index) => (
              <ListChoiceRow
                key={gateModel}
                label={label}
                selected={gateModel === settings.gateModel}
                separated={index > 0}
                onPress={() => void saveVoiceSettings({ gateModel })}
              />
            ))}
          </ListSection>
        ) : null}
        {__DEV__ ? (
          <ListSection footer={gt("Developer options. They apply to the live call at once.")}>
            <ListToggleRow
              icon="brain"
              label={gt("Thinking (dev)")}
              value={settings.thinking}
              onValueChange={(thinking) => void saveVoiceSettings({ thinking })}
            />
            <ListToggleRow
              icon="mic"
              label={gt("Record calls (dev)")}
              value={settings.recordCalls}
              onValueChange={(recordCalls) => void saveVoiceSettings({ recordCalls })}
            />
            <TuningRow
              tuning={settings.tuning}
              setting="minSpeechMs"
              icon="mic"
              label={gt("Minimum speech (dev)")}
              step={0.05}
            />
            <TuningRow
              tuning={settings.tuning}
              setting="minSilenceMs"
              icon="pause"
              label={gt("Silence before scoring (dev)")}
              step={0.05}
            />
            <TuningRow
              tuning={settings.tuning}
              setting="turnWaitMs"
              icon="clock"
              label={gt("Wait when not done (dev)")}
              step={0.1}
            />
            <TuningRow
              tuning={settings.tuning}
              setting="sendScore"
              icon="checkmark"
              label={gt("Send at Smart Turn score (dev)")}
              step={0.01}
            />
            <View className="border-t border-border-subtle">
              <ListActionRow
                icon="arrow.uturn.backward"
                label={gt("Reset to defaults")}
                onPress={() =>
                  void saveVoiceSettings({
                    minSpeechMs: undefined,
                    minSilenceMs: undefined,
                    turnWaitMs: undefined,
                    sendScore: undefined,
                  })
                }
              />
            </View>
          </ListSection>
        ) : null}
      </ScrollView>
    );

  if (Platform.OS === "ios") {
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <SheetHeader presentation="native" title={title} onClose={close} />
        {content}
      </View>
    );
  }
  return (
    <View collapsable={false} className="flex-1 bg-header">
      <AppBar sheet title={title} hideBottomBorder onBack={close} />
      {content}
    </View>
  );
}
