import Foundation

var failures = 0

func check(_ condition: Bool, _ message: String, line: Int = #line) {
  if !condition {
    failures += 1
    print("FAIL line \(line): \(message)")
  }
}

func ramp(_ count: Int, from start: Int) -> [Float] {
  (0..<count).map { Float(start + $0) }
}

do {
  let ring = AudioRing(seconds: 1)
  check(ring.samples(fromMs: 0, toMs: 1000).isEmpty, "an empty ring reads nothing")

  let first = ring.append(ramp(1600, from: 0), atMs: 1000)
  let second = ring.append(ramp(1600, from: 1600), atMs: 1100)
  check(first == 0 && second == 1600, "indices count every sample")
  check(ring.ms(at: 800) == 1050, "a sample's time follows its buffer's anchor")
  check(ring.ms(at: 2400) == 1150, "the second buffer has its own anchor")

  let middle = ring.samples(fromMs: 1050, toMs: 1150)
  check(middle == ramp(1600, from: 800), "a range spans buffers: \(middle.first ?? -1)…\(middle.last ?? -1)")
  check(ring.samples(fromMs: 0, toMs: 5000) == ramp(3200, from: 0), "ranges outside the ring are clamped")
  check(ring.samples(fromMs: 1150, toMs: 1050).isEmpty, "a reversed range is empty")

  _ = ring.append(ramp(16_000, from: 3200), atMs: 1200)
  let all = ring.samples(fromMs: 0, toMs: 10_000)
  check(all.count == 16_000 && all.first == 3200 && all.last == 19_199, "the ring keeps only its capacity")
  check(ring.samples(fromMs: 1000, toMs: 1100).isEmpty, "overwritten audio is gone")

  let gap = ring.append(ramp(1600, from: 19_200), atMs: 5000)
  check(ring.ms(at: gap) == 5000, "a restart re-anchors the clock")
  let acrossGap = ring.samples(fromMs: 2150, toMs: 5050)
  check(acrossGap.count == 800 + 800, "a range across a gap joins the audio on both sides: \(acrossGap.count)")

  ring.clear()
  check(ring.samples(fromMs: 0, toMs: 10_000).isEmpty, "clear forgets the audio")
  let afterClear = ring.append(ramp(160, from: 0), atMs: 6000)
  check(afterClear == gap + 1600, "indices keep counting after clear")
  check(ring.samples(fromMs: 6000, toMs: 6010).count == 160, "audio after clear reads back")
}

do {
  let frame = 512
  let settings = SpeechGate.Settings(threshold: 0.5, minSpeechMs: 96, minSilenceMs: 64)
  var gate = SpeechGate(settings: settings)
  var changes: [SpeechGate.Change] = []
  let probabilities: [Float] = [0.1, 0.9, 0.9, 0.1, 0.9, 0.8, 0.7, 0.9, 0.2, 0.9, 0.1, 0.1, 0.1]
  for (i, probability) in probabilities.enumerated() {
    if let change = gate.push(start: i * frame, count: frame, probability: probability) {
      changes.append(change)
    }
  }
  check(changes.count == 2, "a short blip and a short dip change nothing: \(changes)")
  check(changes.first?.speaking == true && changes.first?.sample == 4 * frame, "speech starts at its first voiced frame")
  check(changes.last?.speaking == false && changes.last?.sample == 10 * frame, "speech ends after its last voiced frame")

  var held = SpeechGate(settings: settings)
  _ = held.push(start: 0, count: frame, probability: 0.9)
  _ = held.push(start: frame, count: frame, probability: 0.9)
  let start = held.push(start: 2 * frame, count: frame, probability: 0.9)
  check(start?.speaking == true && start?.sample == 0, "three 32 ms frames hold 96 ms")
  _ = held.push(start: 3 * frame, count: frame, probability: 0.1)
  let reset = held.reset()
  check(reset?.speaking == false && reset?.sample == 3 * frame, "reset ends speech after its last voiced frame")
  check(held.reset() == nil, "a second reset has nothing to end")

  var instant = SpeechGate(settings: .init(threshold: 0.5, minSpeechMs: 0, minSilenceMs: 0))
  check(instant.push(start: 0, count: frame, probability: 0.5)?.speaking == true, "zero hold starts at once")
  check(instant.push(start: frame, count: frame, probability: 0.4)?.speaking == false, "zero hold ends at once")
}

do {
  let buffer = [Float](repeating: 0.5, count: 800) + [Float](repeating: -0.25, count: 800)
  let windows = MicLevel.windows(buffer, atMs: 1000)
  check(windows.count == 3, "a 100 ms buffer gives three windows: \(windows.count)")
  check(windows.map { $0.atMs } == [1000, 1000 + 533.0 / 16, 1000 + 1066.0 / 16], "each window is timed from its first sample")
  check(abs(windows[0].level - 0.5) < 0.0001, "a window's level is its raw RMS, sign ignored")
  check(abs(windows[2].level - 0.25) < 0.0001, "the last window holds the rest of the buffer")
  check(windows[1].level > 0.25 && windows[1].level < 0.5, "a window across a change mixes both sides")
  check(MicLevel.windows([Float](repeating: 0.1, count: 100), atMs: 0).count == 1, "a short buffer is one window")
  check(MicLevel.windows([], atMs: 0).isEmpty, "no audio, no windows")
  check(MicLevel.windows([Float](repeating: 0, count: 512), atMs: 0).first?.level == 0, "silence reads 0")
}

do {
  let window = 240
  func quiet(_ windows: Int, level: Float = 0) -> [Float] { [Float](repeating: level, count: windows * window) }
  func tone(_ windows: Int) -> [Float] { (0..<windows * window).map { 0.5 * sin(Float($0) * 0.3) } }

  let padded = quiet(30) + tone(100) + quiet(50)
  check(Silence.trimmed(padded).count == (2 + 100 + 6) * window, "the ends keep 20 ms before and 60 ms after")
  check(Silence.trimmed(padded).first == 0, "the margin before speech is the padding itself")

  let sentences = Silence.trimmed(tone(100) + quiet(80) + tone(100))
  check(sentences.count == (100 + 30 + 100) * window, "a pause between sentences shrinks to 300 ms: \(sentences.count / window)")
  check(Array(sentences.suffix(100 * window)) == tone(100), "the next sentence starts intact")

  let comma = tone(50) + quiet(20) + tone(50)
  check(Silence.trimmed(comma) == comma, "a short pause stays as it is")
  check(Silence.trimmed(quiet(5, level: 0.005) + tone(10)).count == (2 + 10) * window, "a faint floor counts as silence")
  check(Silence.trimmed(quiet(50)).isEmpty, "silence alone trims to nothing")
  check(Silence.trimmed(tone(3) + [0.5]).count == 3 * window + 1, "a partial last window is kept whole")
}

do {
  let home: [(overridden: Bool, wanted: Bool, onSpeaker: Bool, expected: Bool?)] = [
    (false, true, false, true), (false, true, true, true), (true, true, false, true), (true, true, true, nil),
    (false, false, false, nil), (false, false, true, nil), (true, false, false, false), (true, false, true, false),
  ]
  for row in home {
    let change = RouteOwner.app(overridden: row.overridden).speakerOverride(wanted: row.wanted, onSpeaker: row.onSpeaker)
    check(change == row.expected, "Amar's own call keeps its speaker choice: \(row)")
  }

  for wanted in [true, false] {
    for onSpeaker in [true, false] {
      let followed = RouteOwner.callKit(chosen: false).speakerOverride(wanted: wanted, onSpeaker: onSpeaker)
      check(followed == nil, "an agent's call leaves iOS's route alone")
      let tapped = RouteOwner.callKit(chosen: true).speakerOverride(wanted: wanted, onSpeaker: onSpeaker)
      check(tapped == (wanted == onSpeaker ? nil : wanted), "a tap moves an agent's call only when it must")
    }
  }
}

if failures > 0 {
  print("\(failures) check(s) failed")
  exit(1)
}
print("voice logic checks passed")
