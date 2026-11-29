import Foundation

/// Paradee pads each sentence with silence (about 0.3 s before, 0.5 s after). Cut both ends to a
/// short margin, judged in 10 ms windows by peak amplitude.
enum Silence {
  static func trimmed(_ samples: [Float]) -> [Float] {
    let window = 240
    let threshold: Float = 0.01
    let loud = stride(from: 0, to: samples.count, by: window).map { start in
      samples[start..<min(start + window, samples.count)].contains { abs($0) >= threshold }
    }
    guard let first = loud.firstIndex(of: true), let last = loud.lastIndex(of: true) else { return [] }
    let start = max(0, first - 2) * window
    let end = min(samples.count, (last + 7) * window)
    return Array(samples[start..<end])
  }
}
