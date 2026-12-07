/// iOS drops a speaker override whenever the route changes. On Amar's own call the app sets it again.
/// On an agent's call the change is Amar picking an output in CallKit or putting AirPods in, so it stands.
enum RouteOwner {
  case app(overridden: Bool)
  case callKit(chosen: Bool)

  /// True forces the speaker, false lets go of it, and nil leaves the route alone.
  func speakerOverride(wanted: Bool, onSpeaker: Bool) -> Bool? {
    switch self {
    case .app(let overridden):
      if wanted { return overridden && onSpeaker ? nil : true }
      return overridden ? false : nil
    case .callKit(let chosen):
      return chosen && wanted != onSpeaker ? wanted : nil
    }
  }
}
