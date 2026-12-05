import CallKit
import PushKit

/// Owns the app's one CXProvider and the VoIP push registry. Main queue only: PushKit, CallKit and
/// the call controller deliver there, and the module's functions run there.
final class VoipCallCenter: NSObject {
  static let shared = VoipCallCenter()
  private static let seenLimit = 64

  let events = VoipEvents()
  private let provider = CXProvider(configuration: VoipCallCenter.configuration())
  private var registry: PKPushRegistry?
  private var calls: [UUID: LiveCall] = [:]
  private var seen: [UUID] = []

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

  /// Reports before anything else on every path; `completion` runs once CallKit has the report.
  func receive(_ payload: [AnyHashable: Any], completion: @escaping () -> Void) {
    // Before iOS 27, provider(_:didActivate:) sometimes never fires unless the configuration is
    // set again before each report (Apple forum thread 835520).
    provider.configuration = Self.configuration()
    switch PushDisposition(payload: payload, now: Date(), live: Set(calls.keys), seen: seen) {
    case .ring(let call):
      ring(call, completion: completion)
    case .reportAgain(let call):
      reportAgain(call, completion: completion)
    case let .endAtOnce(id, callerName, handle, missed):
      remember(id)
      provider.reportNewIncomingCall(with: id, update: Self.update(callerName: callerName, handle: handle)) { error in
        if error == nil { self.provider.reportCall(with: id, endedAt: nil, reason: missed ? .unanswered : .failed) }
        completion()
      }
    }
  }

  func endCall(_ callId: String, reason: CXCallEndedReason) {
    guard let id = UUID(uuidString: callId) else { return }
    finish(id, reporting: reason, emitting: nil)
  }

  private func ring(_ call: IncomingCall, completion: @escaping () -> Void) {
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
      completion()
    }
  }

  /// A report that succeeds means CallKit had already dropped the call, so end the one it just showed.
  private func reportAgain(_ call: IncomingCall, completion: @escaping () -> Void) {
    let update = Self.update(callerName: call.callerName, handle: call.callerThreadId)
    provider.reportNewIncomingCall(with: call.uuid, update: update) { error in
      if error == nil { self.finish(call.uuid, reporting: .failed, emitting: .failed) }
      completion()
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
  private func timeout(for live: LiveCall) -> TimeInterval? {
    switch live.phase {
    case .ringing: return max(0, live.call.expiresAt.timeIntervalSinceNow)
    }
  }

  private func deadlinePassed(_ id: UUID) {
    guard let live = calls[id] else { return }
    switch live.phase {
    case .ringing: finish(id, reporting: .unanswered, emitting: .missed)
    }
  }

  private func finish(_ id: UUID, reporting reason: CXCallEndedReason?, emitting endReason: CallEndReason?) {
    guard let live = calls.removeValue(forKey: id) else { return }
    live.deadline?.cancel()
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
    receive(payload.dictionaryPayload, completion: completion)
  }
}

extension VoipCallCenter: CXProviderDelegate {
  func providerDidReset(_ provider: CXProvider) {
    for id in Array(calls.keys) { finish(id, reporting: nil, emitting: .failed) }
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    finish(action.callUUID, reporting: nil, emitting: .declined)
    action.fulfill()
  }
}

private func hex(_ data: Data) -> String {
  data.map { String(format: "%02x", $0) }.joined()
}
