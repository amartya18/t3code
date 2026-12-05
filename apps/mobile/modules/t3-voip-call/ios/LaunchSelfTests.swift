#if DEBUG
  import CallKit
  import UIKit

  enum LaunchSelfTests {
    static func runIfRequested() {
      let environment = ProcessInfo.processInfo.environment
      if environment["T3_VOIP_PRESTART_TEST"] == "1" {
        PrestartProbe.start()
      } else if environment["T3_VOIP_SELF_TEST"] == "1" {
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { CallKitSelfTest().run() }
      }
    }
  }

  final class PrestartProbe {
    private(set) static var shared: PrestartProbe?
    private static let mountTimeout: TimeInterval = 240

    private let started = Date()
    private var prestarted = false
    private var rootViews = 0
    private var jsLoaded: Date?
    private var sceneConnected: Date?
    private var jsBeforeScene = false
    private var treesBeforeScene = 0
    private var adopted = false
    private var treesAfterScene = 0

    static func start() {
      let probe = PrestartProbe()
      shared = probe
      _ = NotificationCenter.default.addObserver(
        forName: Notification.Name("RCTJavaScriptDidLoadNotification"), object: nil, queue: .main
      ) { _ in
        if probe.jsLoaded == nil { probe.jsLoaded = Date() }
      }
      probe.prestarted = ReactPrestart.startIfNoScene()
      let wait = probe.prestarted ? mountTimeout + 30 : 5
      DispatchQueue.main.asyncAfter(deadline: .now() + wait) { probe.finish() }
    }

    func rootViewCreated() {
      rootViews += 1
    }

    func holdSceneUntilMounted(in window: UIWindow) {
      let deadline = Date().addingTimeInterval(Self.mountTimeout)
      while Self.mountedTrees(in: window) == 0, Date() < deadline {
        RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.1))
      }
      sceneConnected = Date()
      jsBeforeScene = jsLoaded != nil
      treesBeforeScene = Self.mountedTrees(in: window)
    }

    func didAdopt(_ window: UIWindow) {
      adopted = true
      DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
        self.treesAfterScene = Self.mountedTrees(in: window)
        self.finish()
      }
    }

    private func finish() {
      let ok =
        prestarted && jsBeforeScene && treesBeforeScene == 1 && adopted && treesAfterScene == 1 && rootViews == 1
      printResult(
        "T3_VOIP_PRESTART",
        [
          "ok": ok, "prestarted": prestarted, "jsBeforeScene": jsBeforeScene, "treesBeforeScene": treesBeforeScene,
          "adopted": adopted, "treesAfterScene": treesAfterScene, "rootViews": rootViews,
          "msToJs": json(milliseconds(from: started, to: jsLoaded)),
          "msToScene": json(milliseconds(from: started, to: sceneConnected)),
        ])
    }

    /// Root component views with content, one per React tree; LogBox's tree lives in its own window.
    private static func mountedTrees(in view: UIView) -> Int {
      guard let rootClass = NSClassFromString("RCTRootComponentView") else { return 0 }
      return count(view, rootClass)
    }

    private static func count(_ view: UIView, _ rootClass: AnyClass) -> Int {
      if view.isKind(of: rootClass) { return view.subviews.isEmpty ? 0 : 1 }
      return view.subviews.reduce(0) { $0 + count($1, rootClass) }
    }
  }

  final class CallKitSelfTest: NSObject, CXCallObserverDelegate {
    private enum Answer: Equatable {
      case pending, accepted
      case refused(domain: String, code: Int)

      static let alreadyRinging = Answer.refused(
        domain: CXErrorCodeIncomingCallError.errorDomain,
        code: CXErrorCodeIncomingCallError.Code.callUUIDAlreadyExists.rawValue)

      init(_ error: Error?) {
        guard let error = error as NSError? else {
          self = .accepted
          return
        }
        self = .refused(domain: error.domain, code: error.code)
      }

      var json: String {
        switch self {
        case .pending: return "pending"
        case .accepted: return "accepted"
        case let .refused(domain, code): return "refused \(domain) \(code)"
        }
      }
    }

    private static let ringSeconds: TimeInterval = 5

    private let callKit = CXCallObserver()
    private let fresh = UUID()
    private let expired = UUID()
    private let expiresAt = Date().addingTimeInterval(CallKitSelfTest.ringSeconds)
    private var freshAnswer = Answer.pending
    private var duplicateAnswer = Answer.pending
    private var expiredAnswer = Answer.pending
    private var freshRang = false
    private var freshIncomingEvents = 0
    private var freshEndedReason: String?
    private var freshEnded: Date?
    private var freshCallKitEnded: Date?
    private var expiredEvents = 0
    private var expiredCallKitEnded = false

    func run() {
      callKit.setDelegate(self, queue: .main)
      let center = VoipCallCenter.shared
      center.events.observer = { [weak self] in self?.record($0) }
      center.receive(payload(fresh, expiresAt: expiresAt)) { self.freshAnswer = Answer($0) }
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
        center.receive(self.payload(self.fresh, expiresAt: self.expiresAt)) { self.duplicateAnswer = Answer($0) }
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + Self.ringSeconds + 2) {
        center.receive(self.payload(self.expired, expiresAt: Date().addingTimeInterval(-1))) {
          self.expiredAnswer = Answer($0)
        }
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + Self.ringSeconds + 4) { self.finish() }
    }

    private func payload(_ id: UUID, expiresAt: Date) -> [AnyHashable: Any] {
      [
        "callId": id.uuidString.lowercased(), "callerName": "Self-test", "callerThreadId": "self-test",
        "environmentId": "self-test", "expiresAt": NSNumber(value: expiresAt.timeIntervalSince1970 * 1000),
      ]
    }

    private func record(_ event: VoipEvent) {
      switch event {
      case .incoming(let call) where call.uuid == fresh:
        freshIncomingEvents += 1
      case .ended(let call, let reason) where call.uuid == fresh:
        freshEndedReason = reason.rawValue
        freshEnded = Date()
      case .incoming(let call) where call.uuid == expired, .ended(let call, _) where call.uuid == expired:
        expiredEvents += 1
      default:
        break
      }
    }

    func callObserver(_ callObserver: CXCallObserver, callChanged call: CXCall) {
      if call.uuid == fresh {
        if call.hasEnded { freshCallKitEnded = Date() } else { freshRang = true }
      } else if call.uuid == expired, call.hasEnded {
        expiredCallKitEnded = true
      }
    }

    private func finish() {
      let endedMsAfterExpiry = milliseconds(from: expiresAt, to: freshEnded)
      let ok =
        freshAnswer == .accepted && freshEndedReason == "missed" && endedMsAfterExpiry.map { abs($0) < 1500 } == true
        && freshIncomingEvents == 1 && duplicateAnswer == .alreadyRinging && expiredAnswer == .accepted
        && expiredEvents == 0
      let freshResult: [String: Any] = [
        "callKit": freshAnswer.json, "rang": freshRang, "incomingEvents": freshIncomingEvents,
        "endedReason": json(freshEndedReason), "endedMsAfterExpiry": json(endedMsAfterExpiry),
        "callKitEndedMsAfterExpiry": json(milliseconds(from: expiresAt, to: freshCallKitEnded)),
      ]
      let duplicateResult: [String: Any] = ["callKit": duplicateAnswer.json]
      let expiredResult: [String: Any] = [
        "callKit": expiredAnswer.json, "events": expiredEvents, "callKitEnded": expiredCallKitEnded,
      ]
      printResult(
        "T3_VOIP_SELF_TEST", ["ok": ok, "fresh": freshResult, "duplicate": duplicateResult, "expired": expiredResult])
    }
  }

  private func milliseconds(from start: Date, to end: Date?) -> Int? {
    end.map { Int($0.timeIntervalSince(start) * 1000) }
  }

  private func json(_ value: Any?) -> Any {
    value ?? NSNull()
  }

  private func printResult(_ tag: String, _ result: [String: Any]) {
    let data = (try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])) ?? Data()
    print("\(tag) \(String(data: data, encoding: .utf8) ?? "{}")")
    fflush(stdout)
    exit(0)
  }
#endif
