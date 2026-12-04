import AVFoundation
import Foundation

/// Voice diagnostics: the whole call's 16 kHz mono mic audio, the samples Silero and Parakeet get, as FLAC.
/// Gaps such as a mic restart are filled with silence, so sample n is always n / 16 ms after the start.
final class CallRecorder: @unchecked Sendable {
  private static let slack = 160
  private let queue = DispatchQueue(label: "t3.voice.recorder")
  private let events: EventSink
  private var file: AVAudioFile?
  private var originMs = 0.0
  private var written = 0

  init(events: EventSink) {
    self.events = events
  }

  /// Records into `url` until `stop()`. Returns the wall-clock time of the first sample, in Unix ms.
  func start(_ url: URL) throws -> Double {
    try FileManager.default.createDirectory(
      at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    let file = try AVAudioFile(
      forWriting: url,
      settings: [
        AVFormatIDKey: kAudioFormatFLAC,
        AVSampleRateKey: MicConverter.format.sampleRate,
        AVNumberOfChannelsKey: 1,
        AVEncoderBitDepthHintKey: 16,
      ],
      commonFormat: .pcmFormatFloat32,
      interleaved: false
    )
    let startedAtMs = Date().timeIntervalSince1970 * 1000
    let origin = nowMs()
    queue.sync {
      self.file?.close()
      self.file = file
      originMs = origin
      written = 0
    }
    return startedAtMs
  }

  func append(_ samples: [Float], atMs: Double) {
    queue.async { [self] in
      guard file != nil else { return }
      let gap = Int(((atMs - originMs) * AudioRing.samplesPerMs).rounded()) - written
      if gap > Self.slack { writeSilence(gap) }
      write(gap < -Self.slack ? Array(samples.dropFirst(-gap)) : samples)
    }
  }

  /// Closing the file writes the FLAC header's final sample count.
  func stop() {
    queue.sync {
      file?.close()
      file = nil
    }
  }

  private func writeSilence(_ count: Int) {
    var left = count
    while left > 0 {
      let chunk = min(left, 16_000)
      write([Float](repeating: 0, count: chunk))
      left -= chunk
    }
  }

  private func write(_ samples: [Float]) {
    guard let file, !samples.isEmpty,
      let buffer = AVAudioPCMBuffer(
        pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(samples.count))
    else { return }
    buffer.frameLength = buffer.frameCapacity
    samples.withUnsafeBufferPointer { source in
      buffer.floatChannelData![0].update(from: source.baseAddress!, count: source.count)
    }
    do {
      try file.write(from: buffer)
      written += samples.count
    } catch {
      file.close()
      self.file = nil
      events.stage("record.failed \(error)")
    }
  }
}
