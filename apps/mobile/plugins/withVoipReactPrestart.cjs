"use strict";

const fs = require("fs");
const path = require("path");
const { withDangerousMod } = require("expo/config-plugins");

const TEMPLATE_CLASS = `@objc(SceneDelegate)
class SceneDelegate: ExpoAppSceneDelegate {
  // Extension point for config plugins.
}`;

const PRESTARTING_CLASS = `@objc(SceneDelegate)
class SceneDelegate: ExpoAppSceneDelegate, ReactNativePrestarting {
  // Extension point for config plugins.

  static func startReactNative(in window: UIWindow) -> Bool {
    guard let provider = UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider,
      let factory = provider.reactNativeFactory
    else { return false }
    provider.window = window
    factory.startReactNative(
      withModuleName: provider.reactNativeFactoryModuleName, in: window, initialProperties: nil, launchOptions: nil)
    return true
  }

  override func scene(
    _ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
      let provider = UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider,
      let window = ReactPrestart.adopt(into: windowScene)
    else { return super.scene(scene, willConnectTo: session, options: connectionOptions) }
    self.window = window
    provider.window = window
    deliverAsRunningAppEvents(connectionOptions, in: windowScene)
  }

  private func deliverAsRunningAppEvents(_ options: UIScene.ConnectionOptions, in windowScene: UIWindowScene) {
    if !options.urlContexts.isEmpty {
      self.scene(windowScene, openURLContexts: options.urlContexts)
    }
    for userActivity in options.userActivities {
      self.scene(windowScene, continue: userActivity)
    }
    if let shortcutItem = options.shortcutItem {
      self.windowScene(windowScene, performActionFor: shortcutItem) { _ in }
    }
  }
}`;

/** @param {string} sceneDelegateSwift */
function addReactPrestart(sceneDelegateSwift) {
  if (sceneDelegateSwift.includes("ReactNativePrestarting")) return sceneDelegateSwift;
  if (
    !sceneDelegateSwift.includes(TEMPLATE_CLASS) ||
    !sceneDelegateSwift.includes("internal import Expo\n")
  ) {
    throw new Error(
      "withVoipReactPrestart: Expo's SceneDelegate.swift changed shape; update the splice.",
    );
  }
  return sceneDelegateSwift
    .replace(
      "internal import Expo\n",
      "internal import Expo\nimport React\ninternal import T3VoipCall\n",
    )
    .replace(TEMPLATE_CLASS, PRESTARTING_CLASS);
}

function withVoipReactPrestart(config) {
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const { platformProjectRoot, projectName } = cfg.modRequest;
      if (!projectName) throw new Error("withVoipReactPrestart: no iOS project name.");
      const file = path.join(platformProjectRoot, projectName, "SceneDelegate.swift");
      fs.writeFileSync(file, addReactPrestart(fs.readFileSync(file, "utf8")));
      return cfg;
    },
  ]);
}

module.exports = Object.assign(withVoipReactPrestart, { addReactPrestart });
