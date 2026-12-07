import AVFoundation
import CallKit
import PushKit

/// Owns the app's one CXProvider and the VoIP push registry. Main queue only: PushKit, CallKit and
/// the call controller deliver there (CallKit runs `reportNewIncomingCall`'s completion on the
/// delegate queue), and the module's functions run there.
final class VoipCallCenter: NSObject {
  static let shared = VoipCallCenter()
  private static let seenLimit = 64
  private static let answerTimeout: TimeInterval = 20
  private static let activationTimeout: TimeInterval = 10

  let events = VoipEvents()
  private let provider = CXProvider(configuration: VoipCallCenter.configuration())
  private let controller = CXCallController(queue: .main)
  private var registry: PKPushRegistry?
  private var calls: [UUID: LiveCall] = [:]
  private var seen: [UUID] = []
  private var audioActive = false

  override private init() {
    super.init()
    provider.setDelegate(self, queue: .main)
  }

  func registerForPushes() {
    let registry = PKPushRegistry(queue: .main)
    registry.delegate = self
    registry.desiredPushTypes = [.voIP]
    self.registry = registry
  }

  var voipToken: String? {
    registry?.pushToken(for: .voIP).map(hex)
  }

  /// Reports before anything else on every path.
  func receive(_ payload: [AnyHashable: Any], completion: @escaping (Error?) -> Void) {
    // Before iOS 27, provider(_:didActivate:) sometimes never fires unless the configuration is
    // set again before each report (Apple forum thread 835520).
    provider.configuration = Self.configuration()
    switch PushDisposition(payload: payload, now: Date(), live: Set(calls.keys), seen: seen) {
    case .ring(let call):
      ring(call, completion: completion)
    case .reportAgain(let call):
      reportAgain(call, completion: completion)
    case let .endAtOnce(id, callerName, handle, missed):
      provider.reportNewIncomingCall(with: id, update: Self.update(callerName: callerName, handle: handle)) { error in
        if error == nil { self.provider.reportCall(with: id, endedAt: nil, reason: missed ? .unanswered : .failed) }
        completion(error)
      }
      remember(id)
    }
  }

  func fulfillAnswer(_ callId: String) -> Bool {
    guard let id = UUID(uuidString: callId), case .answering(let action)? = calls[id]?.phase else { return false }
    action.fulfill(withDateConnected: Date())
    enter(.answered, id)
    return true
  }

  func failAnswer(_ callId: String) {
    guard let id = UUID(uuidString: callId), case .answering? = calls[id]?.phase else { return }
    finish(id, reporting: .failed, emitting: nil)
  }

  func reportConnected(_ callId: String) {
    guard let id = UUID(uuidString: callId), case .answered? = calls[id]?.phase else { return }
    enter(.connected, id)
  }

  func endCall(_ callId: String, reason: CXCallEndedReason) {
    guard let id = UUID(uuidString: callId) else { return }
    finish(id, reporting: reason, emitting: nil)
  }

  func hangUp(_ callId: String) {
    guard let id = UUID(uuidString: callId), calls[id] != nil else { return }
    controller.request(CXTransaction(action: CXEndCallAction(call: id))) { error in
      if error != nil { self.finish(id, reporting: .failed, emitting: .failed) }
    }
  }

  func setMuted(_ callId: String, _ muted: Bool) {
    guard let id = UUID(uuidString: callId), calls[id] != nil else { return }
    controller.request(CXTransaction(action: CXSetMutedCallAction(call: id, muted: muted))) { _ in }
  }

  private func ring(_ call: IncomingCall, completion: @escaping (Error?) -> Void) {
    remember(call.uuid)
    calls[call.uuid] = LiveCall(call: call)
    enter(.ringing, call.uuid)
    events.send(.incoming(call))
    let update = Self.update(callerName: call.callerName, handle: call.callerThreadId)
    provider.reportNewIncomingCall(with: call.uuid, update: update) { error in
      if let error {
        let code = (error as? CXErrorCodeIncomingCallError)?.code
        let filtered = code == .filteredByDoNotDisturb || code == .filteredByBlockList
        self.finish(call.uuid, reporting: nil, emitting: filtered ? .filtered : .failed)
      }
      completion(error)
    }
    DispatchQueue.main.async { ReactPrestart.startIfNoScene() }
  }

  /// A report that succeeds means CallKit had already dropped the call, so end the one it just showed.
  private func reportAgain(_ call: IncomingCall, completion: @escaping (Error?) -> Void) {
    let update = Self.update(callerName: call.callerName, handle: call.callerThreadId)
    provider.reportNewIncomingCall(with: call.uuid, update: update) { error in
      if error == nil { self.finish(call.uuid, reporting: .failed, emitting: .failed) }
      completion(error)
    }
  }

  private func remember(_ id: UUID) {
    seen.append(id)
    if seen.count > Self.seenLimit { seen.removeFirst(seen.count - Self.seenLimit) }
  }

  private func enter(_ phase: LiveCall.Phase, _ id: UUID) {
    guard var live = calls[id] else { return }
    live.deadline?.cancel()
    live.phase = phase
    live.deadline = timeout(for: live).map { seconds in
      let work = DispatchWorkItem { [weak self] in self?.deadlinePassed(id) }
      DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
      return work
    }
    calls[id] = live
  }

  /// JS may never load on a cold launch from a push to a locked phone, so the ring ends here.
  /// Once answered, CallKit sometimes never activates the audio session (Apple forum thread 835520).
  private func timeout(for live: LiveCall) -> TimeInterval? {
    switch live.phase {
    case .ringing: return max(0, live.call.expiresAt.timeIntervalSinceNow)
    case .answering: return Self.answerTimeout
    case .answered: return audioActive ? nil : Self.activationTimeout
    case .connected: return nil
    }
  }

  private func deadlinePassed(_ id: UUID) {
    guard let live = calls[id] else { return }
    switch live.phase {
    case .ringing: finish(id, reporting: .unanswered, emitting: .missed)
    case .answering, .answered: finish(id, reporting: .failed, emitting: .failed)
    case .connected: break
    }
  }

  private func finish(_ id: UUID, reporting reason: CXCallEndedReason?, emitting endReason: CallEndReason?) {
    assert(Thread.isMainThread)
    guard let live = calls.removeValue(forKey: id) else { return }
    live.deadline?.cancel()
    if case .answering(let action) = live.phase { action.fail() }
    if let reason { provider.reportCall(with: id, endedAt: nil, reason: reason) }
    if let endReason { events.send(.ended(live.call, endReason)) }
  }

  private static func configuration() -> CXProviderConfiguration {
    let configuration = CXProviderConfiguration()
    configuration.supportsVideo = false
    configuration.maximumCallGroups = 1
    configuration.maximumCallsPerCallGroup = 1
    configuration.includesCallsInRecents = true
    configuration.supportedHandleTypes = [.generic]
    return configuration
  }

  private static func update(callerName: String, handle: String?) -> CXCallUpdate {
    let update = CXCallUpdate()
    update.remoteHandle = handle.map { CXHandle(type: .generic, value: $0) }
    update.localizedCallerName = callerName
    update.hasVideo = false
    update.supportsHolding = false
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false
    return update
  }
}

private struct LiveCall {
  enum Phase {
    case ringing
    case answering(CXAnswerCallAction)
    case answered
    case connected
  }

  let call: IncomingCall
  var phase = Phase.ringing
  var deadline: DispatchWorkItem?
}

extension VoipCallCenter: PKPushRegistryDelegate {
  func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
    events.send(.voipToken(hex(pushCredentials.token)))
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    events.send(.voipTokenInvalidated)
  }

  func pushRegistry(
    _ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType,
    completion: @escaping () -> Void
  ) {
    receive(payload.dictionaryPayload) { _ in completion() }
  }
}

extension VoipCallCenter: CXProviderDelegate {
  func providerDidReset(_ provider: CXProvider) {
    if audioActive { events.send(.audioDeactivated) }
    audioActive = false
    for id in Array(calls.keys) { finish(id, reporting: nil, emitting: .failed) }
  }

  /// Sets the category for VoiceEngine's call path but leaves activation to CallKit.
  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    guard let live = calls[action.callUUID], case .ringing = live.phase else { return action.fail() }
    do {
      try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
    } catch {
      action.fail()
      return finish(action.callUUID, reporting: .failed, emitting: .failed)
    }
    enter(.answering(action), action.callUUID)
    events.send(.answerRequested(live.call))
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    let reason: CallEndReason
    switch calls[action.callUUID]?.phase {
    case .connected?: reason = .completed
    default: reason = .declined
    }
    finish(action.callUUID, reporting: nil, emitting: reason)
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
    guard let live = calls[action.callUUID] else { return action.fail() }
    action.fulfill()
    events.send(.muted(live.call, action.isMuted))
  }

  func provider(_ provider: CXProvider, timedOutPerforming action: CXAction) {
    guard let answer = action as? CXAnswerCallAction, case .answering? = calls[answer.callUUID]?.phase else { return }
    finish(answer.callUUID, reporting: .failed, emitting: .failed)
  }

  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    audioActive = true
    for (id, live) in calls {
      if case .answered = live.phase { enter(.answered, id) }
    }
    events.send(.audioActivated)
  }

  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    audioActive = false
    events.send(.audioDeactivated)
  }
}

private func hex(_ data: Data) -> String {
  data.map { String(format: "%02x", $0) }.joined()
}
