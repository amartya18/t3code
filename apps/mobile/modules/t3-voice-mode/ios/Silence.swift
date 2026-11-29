import Foundation

/// Paradee pads each sentence with silence (about 0.3 s before, 0.5 s after). Cut the ends to a
/// short margin and any pause inside to `maxGap`, judged in 10 ms windows by peak amplitude.
enum Silence {
  static func trimmed(_ samples: [Float]) -> [Float] {
    let window = 240
    let threshold: Float = 0.01
    let lead = 2
    let trail = 6
    let maxGap = 30
    let loud = stride(from: 0, to: samples.count, by: window).map { start in
      samples[start..<min(start + window, samples.count)].contains { abs($0) >= threshold }
    }
    guard let last = loud.lastIndex(of: true) else { return [] }
    var keep = [Bool](repeating: false, count: loud.count)
    var since = loud.count
    for index in loud.indices {
      since = loud[index] ? 0 : since + 1
      keep[index] = since <= (index > last ? trail : maxGap - lead)
    }
    var until = loud.count
    for index in loud.indices.reversed() {
      until = loud[index] ? 0 : until + 1
      if until <= lead { keep[index] = true }
    }
    return loud.indices.filter { keep[$0] }.flatMap { samples[$0 * window..<min(($0 + 1) * window, samples.count)] }
  }
}
