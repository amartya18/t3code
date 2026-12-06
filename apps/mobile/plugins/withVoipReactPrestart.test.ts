import { describe, expect, it } from "vite-plus/test";

import withVoipReactPrestart from "./withVoipReactPrestart.cjs";

const { addReactPrestart } = withVoipReactPrestart;

const EXPO_58_SCENE_DELEGATE = `internal import Expo

@objc(SceneDelegate)
class SceneDelegate: ExpoAppSceneDelegate {
  // Extension point for config plugins.
}
`;

describe("addReactPrestart", () => {
  const swift = addReactPrestart(EXPO_58_SCENE_DELEGATE);

  it("lets T3VoipCall start React Native the way the scene would", () => {
    expect(swift).toContain("import React\ninternal import T3VoipCall\n");
    expect(swift).toContain("class SceneDelegate: ExpoAppSceneDelegate, ReactNativePrestarting {");
    expect(swift).toContain(
      "factory.startReactNative(\n      withModuleName: provider.reactNativeFactoryModuleName, in: window,",
    );
  });

  it("adopts a prestarted tree and otherwise starts React Native as Expo does", () => {
    expect(swift).toContain("let window = ReactPrestart.adopt(into: windowScene)");
    expect(swift).toContain(
      "else { return super.scene(scene, willConnectTo: session, options: connectionOptions) }",
    );
  });

  it("runs once per generated file", () => {
    expect(addReactPrestart(swift)).toBe(swift);
  });

  it("fails the prebuild when Expo changes the scene delegate's shape", () => {
    expect(() =>
      addReactPrestart(
        EXPO_58_SCENE_DELEGATE.replace("class SceneDelegate", "final class SceneDelegate"),
      ),
    ).toThrow(/changed shape/);
  });
});
