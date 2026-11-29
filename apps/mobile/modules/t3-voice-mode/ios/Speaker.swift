import AVFoundation
@_implementationOnly import FluidAudio
import Foundation

/// Paradee synthesis in call order onto a player node in the voice engine's graph, so the echo
/// canceller hears what we play. Every accepted item ends with one `finished` or `stopped` event.
actor Speaker {
  private struct Item {
    let id: String
    let seq: Int
  }

  static let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24_000, channels: 1, interleaved: false)!

  private let events: EventSink
  private let controls: Controls
  private var tts: ParadeeManager?
  private var voice = ParadeeVoice.afHeart
  private var speed: Float = 1
  private var engine: AVAudioEngine?
  private var player: AVAudioPlayerNode?
  private var live: [Item] = []
  private var playing: [String] = []
  private var tasks: [String: Task<Error?, Never>] = [:]
  private var tail: Task<Error?, Never>?

  init(events: EventSink, controls: Controls) {
    self.events = events
    self.controls = controls
  }

  /// An English Paradee voice; anything else reads as `af_heart`.
  static func paradeeVoice(_ id: String) -> ParadeeVoice {
    ParadeeVoice(rawValue: id).flatMap { $0.language.isEnglish ? $0 : nil } ?? .afHeart
  }

  func apply(_ config: VoiceConfig) {
    voice = Self.paradeeVoice(config.voiceId)
    speed = config.speed
  }

  /// CPU only: iOS refuses the GPU in the background, and Paradee's LSTMs abort there anyway.
  func load(_ config: VoiceConfig) async throws {
    apply(config)
    guard tts == nil else { return }
    let manager = ParadeeManager(version: .v13, variant: .int8, directory: ModelStore.root, computeUnits: .cpuOnly)
    let (voice, speed) = (self.voice, self.speed)
    try await onParadeeThread {
      try await manager.initialize(voices: [voice])
      // The first sentence would otherwise pay for parsing the lexicon and Core ML's first prediction.
      _ = try await manager.synthesize(text: "Hi.", voice: voice, speed: speed)
    }
    tts = manager
  }

  func unload() async {
    await tts?.cleanup()
    tts = nil
  }

  func synthesize(_ text: String) async throws -> [Float] {
    guard let tts else { throw VoiceModeError.modelsMissing }
    let (voice, speed) = (self.voice, self.speed)
    return try await onParadeeThread { try await tts.synthesize(text: text, voice: voice, speed: speed) }
  }

  func phonemes(_ text: String) async throws -> String {
    guard let tts else { throw VoiceModeError.modelsMissing }
    let voice = self.voice
    return try await onParadeeThread { try await tts.phonemes(for: text, voice: voice) }
  }

  /// The threads Paradee's actor runs on with and without `onParadeeThread`, for the self-test.
  func paradeeThreads() async throws -> [String: String] {
    guard let tts else { throw VoiceModeError.modelsMissing }
    let unpreferred = await Task.detached { await tts.threadName() }.value
    let preferred = try await onParadeeThread { await tts.threadName() }
    return ["preferred": preferred, "default": unpreferred]
  }

  /// An idle default actor runs on its caller's thread unless that thread is already a task executor's,
  /// so a preference set mid-task isn't enough: `work` starts on Paradee's thread in a task of its own.
  private nonisolated func onParadeeThread<T: Sendable>(_ work: @escaping @Sendable () async throws -> T) async throws -> T {
    let task = Task(executorPreference: ParadeeExecutor.shared, operation: work)
    return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
  }

  /// A new graph after a route change or interruption: what played on the old one is gone, queued items carry over.
  func attach(_ engine: AVAudioEngine?) {
    let lost = playing
    playing = []
    if let player, let old = self.engine {
      player.stop()
      old.detach(player)
    }
    self.engine = engine
    player = makePlayer()
    for id in lost { finish(id, "stopped") }
  }

  /// Plays a short sound file through the call's route on a node of its own, so stopping speech can't cut it.
  func chime(_ url: URL) async throws {
    guard let engine, engine.isRunning else { throw VoiceModeError.notStarted }
    let file = try AVAudioFile(forReading: url)
    let node = AVAudioPlayerNode()
    engine.attach(node)
    engine.connect(node, to: engine.mainMixerNode, format: file.processingFormat)
    node.scheduleFile(file, at: nil, completionHandler: nil)
    node.play()
    let ms = Double(file.length) / file.processingFormat.sampleRate * 1000 + 60
    try? await Task.sleep(nanoseconds: UInt64(ms * 1_000_000))
    node.stop()
    engine.detach(node)
  }

  func stopAll() {
    for item in live { tasks[item.id]?.cancel() }
    let all = live.map(\.id)
    attach(nil)
    for id in all { finish(id, "stopped") }
  }

  func speak(id: String, text: String, seq: Int) async throws {
    guard engine != nil else { throw VoiceModeError.notStarted }
    guard seq >= controls.stopBefore else { return events.playback(id, "stopped") }
    live.append(Item(id: id, seq: seq))
    let previous = tail
    let task = Task {
      _ = await previous?.value
      return await self.render(id: id, text: text)
    }
    tail = task
    tasks[id] = task
    let failure = await task.value
    tasks[id] = nil
    if let failure { throw failure }
  }

  func stop(fadeMs: Double, seq: Int) {
    let doomed = Set(live.filter { $0.seq < seq }.map(\.id))
    guard !doomed.isEmpty else { return }
    for id in doomed { tasks[id]?.cancel() }
    if playing.contains(where: doomed.contains), let old = player, let engine {
      let lost = playing
      playing = []
      player = makePlayer()
      Task { await self.fadeOut(old, from: engine, fadeMs: fadeMs) }
      for id in lost where !doomed.contains(id) { finish(id, "stopped") }
    }
    for id in doomed { finish(id, "stopped") }
  }

  func applyVolume() {
    player?.volume = controls.volume
  }

  private func makePlayer() -> AVAudioPlayerNode? {
    guard let engine else { return nil }
    let node = AVAudioPlayerNode()
    engine.attach(node)
    engine.connect(node, to: engine.mainMixerNode, format: Self.format)
    node.volume = controls.volume
    if engine.isRunning { node.play() }
    return node
  }

  private func render(id: String, text: String) async -> Error? {
    guard isLive(id) else { return nil }
    guard tts != nil else {
      finish(id, "stopped")
      return VoiceModeError.modelsMissing
    }
    events.stage("synth.start:\(id)")
    do {
      let samples = try await Silence.trimmed(synthesize(text))
      events.stage("synth.end:\(id) \(samples.count / 24)ms")
      guard isLive(id) else { return nil }
      schedule(id, samples)
      return nil
    } catch {
      guard isLive(id) else { return nil }
      finish(id, "stopped")
      events.error("synth_failed", error)
      return error
    }
  }

  private func schedule(_ id: String, _ samples: [Float]) {
    guard let player, let engine else { return finish(id, "stopped") }
    guard !samples.isEmpty,
      let buffer = AVAudioPCMBuffer(pcmFormat: Self.format, frameCapacity: AVAudioFrameCount(samples.count)),
      let channel = buffer.floatChannelData?[0]
    else { return finish(id, "finished") }
    buffer.frameLength = AVAudioFrameCount(samples.count)
    samples.withUnsafeBufferPointer { channel.update(from: $0.baseAddress!, count: samples.count) }
    player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
      Task { await self?.played(id, on: player) }
    }
    if playing.isEmpty { started(id) }
    playing.append(id)
    // play() raises an Objective-C exception when the system has stopped the engine.
    if !player.isPlaying, engine.isRunning { player.play() }
  }

  private func played(_ id: String, on node: AVAudioPlayerNode) {
    guard node === player, playing.first == id else { return }
    playing.removeFirst()
    events.stage("play.end:\(id)")
    finish(id, "finished")
    if let next = playing.first { started(next) }
  }

  private func started(_ id: String) {
    events.stage("play.start:\(id)")
    events.playback(id, "started")
  }

  private func finish(_ id: String, _ state: String) {
    guard let index = live.firstIndex(where: { $0.id == id }) else { return }
    live.remove(at: index)
    events.playback(id, state)
  }

  private func isLive(_ id: String) -> Bool {
    live.contains { $0.id == id }
  }

  private func fadeOut(_ node: AVAudioPlayerNode, from engine: AVAudioEngine, fadeMs: Double) async {
    let steps = max(1, Int(fadeMs / 10))
    let start = node.volume
    for step in 1...steps where fadeMs > 0 {
      node.volume = start * Float(steps - step) / Float(steps)
      try? await Task.sleep(nanoseconds: UInt64(fadeMs / Double(steps) * 1_000_000))
    }
    node.stop()
    engine.detach(node)
  }
}

extension ParadeeManager {
  fileprivate func threadName() -> String {
    Thread.current.name.flatMap { $0.isEmpty ? nil : $0 } ?? (Thread.isMainThread ? "main" : "unnamed")
  }
}
