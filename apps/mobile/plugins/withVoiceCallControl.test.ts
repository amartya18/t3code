import { describe, expect, it } from "vite-plus/test";

import withVoiceCallControl from "./withVoiceCallControl.cjs";

const { addVoiceCallControl, appSwift } = withVoiceCallControl;

// The index.swift expo-widgets 58.0.29 generates for this app's two widgets.
const INDEX_SWIFT = `import WidgetKit
import SwiftUI
internal import ExpoWidgets

@main
struct ExportWidgets0: WidgetBundle {
  var body: some Widget {
    if #available(iOS 17.0, *) {
      SubscriptionUsage()
    }
    AgentActivity()
    WidgetLiveActivity()
  }
}`;

describe("addVoiceCallControl", () => {
  const swift = addVoiceCallControl(INDEX_SWIFT);

  it("registers the control in the widget bundle on iOS 18", () => {
    expect(swift).toContain(
      "  var body: some Widget {\n    if #available(iOS 18.0, *) {\n      StartVoiceCallControl()\n    }\n    if #available(iOS 17.0, *) {",
    );
    expect(swift).toContain("struct StartVoiceCallControl: ControlWidget {");
    expect(swift).toContain("import SwiftUI\nimport AppIntents\n");
  });

  it("uses the same foreground intent for the assigned control and the app shortcut", () => {
    expect(swift).toContain('StaticControlConfiguration(kind: "StartVoiceCall")');
    expect(swift).toContain("ControlWidgetButton(action: StartVoiceCallIntent())");
    for (const source of [swift, appSwift]) {
      expect(source).toContain("struct StartVoiceCallIntent: AppIntent");
      expect(source).toContain("openAppWhenRun = true");
      expect(source).toContain(".foreground");
    }
    expect(appSwift).toContain("AppShortcutsProvider");
    expect(appSwift).toContain("intent: StartVoiceCallIntent()");
    expect(appSwift).toContain("T3VoipCallModule.startHomeVoiceCall()");
    expect(swift).not.toContain("T3VoipCall");
  });

  it("runs once per generated file", () => {
    expect(addVoiceCallControl(swift)).toBe(swift);
  });

  it("fails the prebuild when expo-widgets changes the bundle's shape", () => {
    expect(() => addVoiceCallControl(INDEX_SWIFT.replace("ExportWidgets0", "Widgets"))).toThrow(
      /changed shape/,
    );
  });
});
