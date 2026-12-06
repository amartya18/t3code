import UIKit

/// Adopted by the app's `@objc(SceneDelegate)` class (withVoipReactPrestart.cjs), which starts React Native
/// the way its scene would.
public protocol ReactNativePrestarting: AnyObject {
  /// False when React Native can't start yet.
  static func startReactNative(in window: UIWindow) -> Bool
}

/// Expo starts React Native only when a scene connects, and neither a VoIP push to a killed app nor
/// an answer on the lock screen connects one, so a ringing call would never reach JS. This starts it
/// in a window no scene shows. The scene that connects later adopts that window's React tree,
/// because starting another would mount the app twice on one JS runtime. Main queue only.
public enum ReactPrestart {
  private static var window: UIWindow?

  @discardableResult
  static func startIfNoScene() -> Bool {
    guard window == nil, UIApplication.shared.connectedScenes.isEmpty,
      let sceneDelegate = NSClassFromString("SceneDelegate") as? ReactNativePrestarting.Type
    else { return false }
    let window = UIWindow(frame: .zero)
    guard sceneDelegate.startReactNative(in: window) else { return false }
    self.window = window
    return true
  }

  /// A window for `windowScene` holding the React tree started before it connected, or nil.
  public static func adopt(into windowScene: UIWindowScene) -> UIWindow? {
    guard let prestarted = window else { return nil }
    window = nil
    #if DEBUG
      PrestartProbe.shared?.holdSceneUntilMounted(in: prestarted)
    #endif
    guard let root = prestarted.rootViewController else { return nil }
    prestarted.rootViewController = nil
    let adopted = UIWindow(windowScene: windowScene)
    adopted.rootViewController = root
    adopted.makeKeyAndVisible()
    #if DEBUG
      PrestartProbe.shared?.didAdopt(adopted)
    #endif
    return adopted
  }
}
