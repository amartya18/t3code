import ExpoModulesCore

/// Expo delivers an event to every module that declares its name, so the name is unique to this module.
let voipCallEventName = "T3VoipCallEvent"

/// Holds events while no JS listener is attached, as on a cold launch from a push before JS loads,
/// then hands them over in order. Main queue only.
final class VoipEvents {
  private static let limit = 64
  private weak var listener: T3VoipCallModule?
  private var pending: [[String: Any]] = []
  #if DEBUG
    var observer: ((VoipEvent) -> Void)?
  #endif

  func send(_ event: VoipEvent) {
    #if DEBUG
      observer?(event)
    #endif
    let body = event.body
    if let listener { return listener.sendEvent(voipCallEventName, body) }
    pending.append(body)
    if pending.count > Self.limit { pending.removeFirst(pending.count - Self.limit) }
  }

  func attach(_ module: T3VoipCallModule) {
    listener = module
    for body in take() { module.sendEvent(voipCallEventName, body) }
  }

  func detach(_ module: T3VoipCallModule) {
    if listener === module { listener = nil }
  }

  func take() -> [[String: Any]] {
    defer { pending.removeAll() }
    return pending
  }
}
