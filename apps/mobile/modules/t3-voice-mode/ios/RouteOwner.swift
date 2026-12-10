/// iOS drops a speaker override whenever the route changes.
enum RouteOwner {
  case app(overridden: Bool)
  case callKit(chosen: Bool)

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
