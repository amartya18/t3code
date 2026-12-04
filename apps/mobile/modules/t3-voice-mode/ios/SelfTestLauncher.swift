import ExpoModulesCore
import Foundation
import UIKit

/// Runs only on a simulator launched with T3_VOICE_SELF_TEST=1 (fork-ios-compile.yml), or
/// T3_VOICE_SOAK_MINUTES=<n> to synthesize back to back for that long instead.
public class VoiceSelfTestLauncher: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    #if targetEnvironment(simulator)
      let environment = ProcessInfo.processInfo.environment
      let soakMinutes = environment["T3_VOICE_SOAK_MINUTES"].flatMap(Double.init) ?? 0
      if environment["T3_VOICE_SELF_TEST"] == "1" || soakMinutes > 0 {
        Task.detached { await VoiceSelfTestLauncher.run(soakMinutes: soakMinutes) }
      }
    #endif
    return true
  }

  private static func run(soakMinutes: Double) async {
    let engine = VoiceEngine()
    let tag = soakMinutes > 0 ? "T3_VOICE_SOAK" : "T3_VOICE_SELF_TEST"
    let line: String
    do {
      await engine.configure(
        VoiceConfig(
          vad: .init(threshold: 0.5, minSpeechMs: 250, minSilenceMs: 300), voiceId: "af_heart", speed: 1,
          aec: false, logStages: false))
      let started = Date()
      try await engine.downloadModels()
      print("\(tag)_DOWNLOAD_MS \(Int(Date().timeIntervalSince(started) * 1000))")
      let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("T3VoiceSelfTest", isDirectory: true)
      if soakMinutes > 0 {
        line = try await engine.soak(minutes: soakMinutes)
      } else {
        line = try await engine.selfTest(dumpTo: folder)
      }
    } catch {
      line = (try? selfTestJSON(["ok": false, "error": String(describing: error)])) ?? "{\"ok\":false}"
    }
    print("\(tag) \(line)")
    fflush(stdout)
    exit(0)
  }
}
