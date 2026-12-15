"use strict";

// Precede expo-widgets so its reverse-ordered mods write index.swift before this extends it.
// Appending to index.swift keeps the control in sources the widget target already compiles.

const fs = require("fs");
const path = require("path");
const { IOSConfig, withDangerousMod } = require("expo/config-plugins");

const TARGET_NAME = "ExpoWidgetsTarget";
const BUNDLE_BODY = "struct ExportWidgets0: WidgetBundle {\n  var body: some Widget {";

// WidgetKit needs the intent in both targets but runs the foreground action in the app.
const intentSwift = (target) => `
@available(iOS 18.0, *)
struct StartVoiceCallIntent: AppIntent {
  static let title: LocalizedStringResource = "Start voice call"
  static let openAppWhenRun = true

  @available(iOS 26.0, *)
  static var supportedModes: IntentModes { .foreground }

  @MainActor
  func perform() async throws -> some IntentResult {
    ${target === "app" ? "T3VoipCallModule.startHomeVoiceCall()\n    return .result()" : ".result()"}
  }
}
`;

const appSwift = String.raw`import AppIntents
internal import T3VoipCall
${intentSwift("app")}
struct VoiceCallShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: StartVoiceCallIntent(),
      phrases: ["Start a voice call in \(.applicationName)"],
      shortTitle: "Start voice call",
      systemImageName: "waveform"
    )
  }
}
`;

const controlSwift = `

@available(iOS 18.0, *)
struct StartVoiceCallControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "StartVoiceCall") {
      ControlWidgetButton(action: StartVoiceCallIntent()) {
        Label("Start voice call", systemImage: "waveform")
      }
    }
    .displayName("Start voice call")
    .description("Opens T3 Code in a voice call with Home.")
  }
}
${intentSwift("widget")}`;

/** @param {string} indexSwift */
function addVoiceCallControl(indexSwift) {
  if (indexSwift.includes("StartVoiceCallControl")) return indexSwift;
  if (!indexSwift.includes(BUNDLE_BODY) || !indexSwift.includes("import SwiftUI\n")) {
    throw new Error(
      "withVoiceCallControl: expo-widgets' index.swift changed shape; update the control splice.",
    );
  }
  return (
    indexSwift
      .replace("import SwiftUI\n", "import SwiftUI\nimport AppIntents\n")
      .replace(
        BUNDLE_BODY,
        `${BUNDLE_BODY}\n    if #available(iOS 18.0, *) {\n      StartVoiceCallControl()\n    }`,
      ) + controlSwift
  );
}

function withVoiceCallControl(config) {
  config = IOSConfig.XcodeProjectFile.withBuildSourceFile(config, {
    filePath: "StartVoiceCallIntent.swift",
    contents: appSwift,
    overwrite: true,
  });
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const indexPath = path.join(cfg.modRequest.platformProjectRoot, TARGET_NAME, "index.swift");
      fs.writeFileSync(indexPath, addVoiceCallControl(fs.readFileSync(indexPath, "utf8")));
      return cfg;
    },
  ]);
}

module.exports = Object.assign(withVoiceCallControl, { addVoiceCallControl, appSwift });
