import Foundation

struct SpeechGate {
  struct Settings: Equatable {
    let threshold: Float
    let minSpeechMs: Double
    let minSilenceMs: Double
  }

  struct Change: Equatable {
    let speaking: Bool
    let sample: Int
  }

  var settings: Settings
  private var speaking = false
  private var turningSince: Int?
  private var processedEnd = 0

  init(settings: Settings) {
    self.settings = settings
  }

  mutating func push(start: Int, count: Int, probability: Float) -> Change? {
    processedEnd = start + count
    guard (probability >= settings.threshold) != speaking else {
      turningSince = nil
      return nil
    }
    let since = turningSince ?? start
    turningSince = since
    let holdMs = speaking ? settings.minSilenceMs : settings.minSpeechMs
    guard Double(processedEnd - since) >= holdMs * AudioRing.samplesPerMs else { return nil }
    speaking.toggle()
    turningSince = nil
    return Change(speaking: speaking, sample: since)
  }

  mutating func reset() -> Change? {
    defer {
      speaking = false
      turningSince = nil
    }
    return speaking ? Change(speaking: false, sample: turningSince ?? processedEnd) : nil
  }
}
