import CallKit
import ExpoModulesCore

enum RemoteEndReason: String, Enumerable {
  case remoteEnded, unanswered, answeredElsewhere, failed, declinedElsewhere

  var callKit: CXCallEndedReason {
    switch self {
    case .remoteEnded: return .remoteEnded
    case .unanswered: return .unanswered
    case .answeredElsewhere: return .answeredElsewhere
    case .failed: return .failed
    case .declinedElsewhere: return .declinedElsewhere
    }
  }
}

public final class T3VoipCallModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3VoipCall")
    Events(voipCallEventName)

    OnStartObserving(voipCallEventName) {
      DispatchQueue.main.async { VoipCallCenter.shared.events.attach(self) }
    }

    OnStopObserving(voipCallEventName) {
      DispatchQueue.main.async { VoipCallCenter.shared.events.detach(self) }
    }

    OnDestroy {
      DispatchQueue.main.async { VoipCallCenter.shared.events.detach(self) }
    }

    AsyncFunction("pendingEvents") { () -> [[String: Any]] in
      VoipCallCenter.shared.events.take()
    }.runOnQueue(.main)

    AsyncFunction("currentVoipToken") { () -> String? in
      VoipCallCenter.shared.voipToken
    }.runOnQueue(.main)

    AsyncFunction("fulfillAnswer") { (callId: String) -> Bool in
      VoipCallCenter.shared.fulfillAnswer(callId)
    }.runOnQueue(.main)

    AsyncFunction("failAnswer") { (callId: String) in
      VoipCallCenter.shared.failAnswer(callId)
    }.runOnQueue(.main)

    AsyncFunction("reportConnected") { (callId: String) in
      VoipCallCenter.shared.reportConnected(callId)
    }.runOnQueue(.main)

    AsyncFunction("endCall") { (callId: String, reason: RemoteEndReason) in
      VoipCallCenter.shared.endCall(callId, reason: reason.callKit)
    }.runOnQueue(.main)

    AsyncFunction("hangUp") { (callId: String) in
      VoipCallCenter.shared.hangUp(callId)
    }.runOnQueue(.main)

    AsyncFunction("setMuted") { (callId: String, muted: Bool) in
      VoipCallCenter.shared.setMuted(callId, muted)
    }.runOnQueue(.main)

    AsyncFunction("simulateIncoming") { (payload: [String: Any]) in
      #if DEBUG
        VoipCallCenter.shared.receive(payload) { _ in }
      #endif
    }.runOnQueue(.main)
  }
}
