import ExpoModulesCore
import Intents

/// Registers for VoIP pushes at launch, before JS loads, so a push that relaunches the app is reported.
public final class T3VoipCallSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    VoipCallCenter.shared.registerForPushes()
    return true
  }

  public func application(
    _ application: UIApplication, continue userActivity: NSUserActivity,
    restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
  ) -> Bool {
    guard let intent = userActivity.interaction?.intent as? INStartCallIntent,
      let threadId = intent.contacts?.first?.personHandle?.value, !threadId.isEmpty
    else { return false }
    VoipCallCenter.shared.events.send(.startCallFromRecents(threadId: threadId))
    return true
  }
}
