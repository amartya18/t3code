import Foundation

struct IncomingCall: Equatable {
  let uuid: UUID
  /// UUID.uuidString uppercases, so the server's spelling is kept for the ids events hand back.
  let callId: String
  let callerName: String
  let callerThreadId: String
  let environmentId: String
  let expiresAt: Date

  init?(payload: [AnyHashable: Any]) {
    guard
      let callId = payload["callId"] as? String,
      let uuid = UUID(uuidString: callId),
      let callerName = nonEmptyText(payload["callerName"]),
      let callerThreadId = nonEmptyText(payload["callerThreadId"]),
      let environmentId = nonEmptyText(payload["environmentId"]),
      let expiresAt = timestamp(payload["expiresAt"])
    else { return nil }
    self.uuid = uuid
    self.callId = callId
    self.callerName = callerName
    self.callerThreadId = callerThreadId
    self.environmentId = environmentId
    self.expiresAt = expiresAt
  }

  var fields: [String: Any] {
    [
      "callId": callId, "callerName": callerName, "callerThreadId": callerThreadId,
      "environmentId": environmentId, "expiresAt": expiresAt.timeIntervalSince1970 * 1000,
    ]
  }
}

/// Every case reports a call to CallKit: iOS ends an app that receives a VoIP push without
/// reporting one, and stops delivering them to an app that keeps doing so.
enum PushDisposition: Equatable {
  case ring(IncomingCall)
  /// CallKit refuses a UUID it is already showing, so reporting it again rings nothing.
  case reportAgain(IncomingCall)
  case endAtOnce(UUID, callerName: String, handle: String?, missed: Bool)

  static let unknownCaller = "T3 agent"

  init(payload: [AnyHashable: Any], now: Date, live: Set<UUID>, seen: [UUID]) {
    guard let call = IncomingCall(payload: payload) else {
      self = .endAtOnce(UUID(), callerName: Self.unknownCaller, handle: nil, missed: false)
      return
    }
    if live.contains(call.uuid) {
      self = .reportAgain(call)
    } else if seen.contains(call.uuid) {
      self = .endAtOnce(UUID(), callerName: call.callerName, handle: call.callerThreadId, missed: false)
    } else if now > call.expiresAt {
      self = .endAtOnce(call.uuid, callerName: call.callerName, handle: call.callerThreadId, missed: true)
    } else {
      self = .ring(call)
    }
  }
}

enum CallEndReason: String {
  case completed, declined, missed, filtered, failed
}

enum VoipEvent {
  case incoming(IncomingCall)
  case answerRequested(IncomingCall)
  case muted(IncomingCall, Bool)
  case ended(IncomingCall, CallEndReason)
  case audioActivated
  case audioDeactivated
  case voipToken(String)
  case voipTokenInvalidated
  case startHomeVoiceCall
  case startCallFromRecents(threadId: String)

  var body: [String: Any] {
    switch self {
    case .incoming(let call):
      return call.fields.merging(["type": "incoming"]) { $1 }
    case .answerRequested(let call):
      return call.fields.merging(["type": "answerRequested"]) { $1 }
    case .muted(let call, let muted):
      return call.fields.merging(["type": "muted", "muted": muted]) { $1 }
    case .ended(let call, let reason):
      return call.fields.merging(["type": "ended", "reason": reason.rawValue]) { $1 }
    case .audioActivated:
      return ["type": "audioActivated"]
    case .audioDeactivated:
      return ["type": "audioDeactivated"]
    case .voipToken(let token):
      return ["type": "voipToken", "token": token]
    case .voipTokenInvalidated:
      return ["type": "voipTokenInvalidated"]
    case .startHomeVoiceCall:
      return ["type": "startHomeVoiceCall"]
    case .startCallFromRecents(let threadId):
      return ["type": "startCallFromRecents", "threadId": threadId]
    }
  }
}

private func nonEmptyText(_ value: Any?) -> String? {
  guard let text = value as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
  return text
}

private func timestamp(_ value: Any?) -> Date? {
  if let ms = value as? NSNumber { return Date(timeIntervalSince1970: ms.doubleValue / 1000) }
  guard let text = value as? String else { return nil }
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  if let date = formatter.date(from: text) { return date }
  formatter.formatOptions = [.withInternetDateTime]
  return formatter.date(from: text)
}
