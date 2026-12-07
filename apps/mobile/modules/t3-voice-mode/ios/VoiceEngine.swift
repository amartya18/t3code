import AVFoundation
import Foundation
import UIKit

/// One AVAudioEngine for the mic and the voice, so Apple's voice processing cancels our own speech.
actor VoiceEngine {
  nonisolated let events: EventSink
  nonisolated let controls: Controls
  nonisolated let ring: AudioRing
  nonisolated let levels: MicLevelEvents
  nonisolated let recorder: CallRecorder
  let listener: Listener
  let transcriber = Transcriber()
  let turn = TurnDetector()
  let speaker: Speaker
  private(set) var config: VoiceConfig?
  private var audio: AVAudioEngine?
  private var running = false
  private var downloading = false
  private var loading: Task<Void, Error>?
  private var sessionObservers: [NSObjectProtocol] = []
  private var engineObserver: NSObjectProtocol?
  private var stopping: Task<Void, Never>?
  private var restart: Task<Void, Never>?
  private var settling: Task<Void, Never>?
  private var speakerOverride = false
  private var callKitOwnsAudioSession = false

  init() {
    let events = EventSink()
    let controls = Controls()
    let ring = AudioRing(seconds: 60)
    self.events = events
    self.controls = controls
    self.ring = ring
    levels = MicLevelEvents(events)
    recorder = CallRecorder(events: events)
    listener = Listener(events: events, ring: ring)
    speaker = Speaker(events: events, controls: controls)
  }

  func configure(_ config: VoiceConfig) async {
    self.config = config
    await listener.apply(config.vad)
    await speaker.apply(config)
  }

  func requireConfig() throws -> VoiceConfig {
    guard let config else { throw VoiceModeError.notConfigured }
    return config
  }

  func modelStatus() throws -> [String: Any] {
    ModelStore.status(try requireConfig())
  }

  func downloadModels() async throws {
    let config = try requireConfig()
    guard !downloading else { throw VoiceModeError.busy }
    downloading = true
    defer { downloading = false }
    let progress = DownloadProgressEvents(events)
    do {
      try await ModelStore.download(config) { part, fraction in progress.report(part, fraction) }
      progress.finish("ready")
    } catch {
      progress.finish("failed")
      throw error
    }
  }

  func deleteModels() async throws {
    guard !running, !downloading else { throw VoiceModeError.busy }
    _ = await loading?.result
    await listener.unload()
    await transcriber.unload()
    await turn.unload()
    await speaker.unload()
    try ModelStore.delete()
  }

  func prepare() async throws {
    let config = try requireConfig()
    guard !running, ModelStore.isReady(config) else { return }
    try await load(config)
  }

  func start() async throws {
    await stopping?.value
    guard !running else { return }
    let config = try requireConfig()
    running = true
    callKitOwnsAudioSession = config.callKitOwnsAudioSession
    if !callKitOwnsAudioSession { controls.speaker = false }
    do {
      guard await AVAudioApplication.requestRecordPermission() else { throw VoiceModeError.permissionDenied }
      guard ModelStore.isReady(config) else { throw VoiceModeError.modelsMissing }
      try await load(config)
      guard running else { return }
      ring.clear()
      listener.input.yield(.reset)
      try activateSession()
      try await buildAudio()
      await applyRoute(chosen: controls.speaker)
      observeSession()
      settling = Task { try? await Task.sleep(nanoseconds: 1_000_000_000) }
    } catch {
      await stop()
      throw error
    }
  }

  private func load(_ config: VoiceConfig) async throws {
    let previous = loading
    let task = Task {
      _ = await previous?.result
      async let heard: Void = self.listener.load()
      async let written: Void = self.transcriber.load()
      async let turned: Void = self.turn.load()
      async let spoken: Void = self.speaker.load(config)
      _ = try await (heard, written, turned, spoken)
    }
    loading = task
    try await task.value
  }

  func stop() async {
    guard running else {
      recorder.stop()
      await stopping?.value
      return
    }
    running = false
    settling?.cancel()
    restart?.cancel()
    for observer in sessionObservers { NotificationCenter.default.removeObserver(observer) }
    sessionObservers.removeAll()
    let releasesSession = !callKitOwnsAudioSession
    let task = Task {
      await self.restart?.value
      await self.teardownAudio()
      self.recorder.stop()
      await self.speaker.stopAll()
      self.listener.input.yield(.reset)
      await self.leaveRoute()
      if releasesSession {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
      }
    }
    stopping = task
    await task.value
    stopping = nil
  }

  func setVocabulary(_ terms: [VocabularyTerm]) async throws {
    try await transcriber.setVocabulary(terms)
  }

  func transcribe(fromMs: Double, toMs: Double) async throws -> String {
    try await transcriber.transcribe(ring.samples(fromMs: fromMs, toMs: toMs))
  }

  func turnScore(fromMs: Double, toMs: Double) async throws -> Float {
    try await turn.probability(ring.samples(fromMs: fromMs, toMs: toMs))
  }

  func speak(id: String, text: String, seq: Int) async throws {
    try await speaker.speak(id: id, text: text, seq: seq)
  }

  nonisolated func setMuted(_ muted: Bool) {
    controls.muted = muted
    if muted { levels.silence() }
    Task { await self.applyMute() }
  }

  nonisolated func setSpeaker(_ on: Bool) {
    controls.speaker = on
    Task { await self.applyRoute(chosen: true) }
  }

  /// Voice processing stops the engine just after start and iOS restarts it about 0.4 s later, so
  /// the start chime waits for that restart, or 1 s when none comes.
  func playChime(_ url: URL) async throws {
    await settling?.value
    await restart?.value
    try await speaker.chime(url)
  }

  nonisolated func duck(_ level: Double) {
    controls.volume = Float(min(max(level, 0), 1))
    Task { await self.speaker.applyVolume() }
  }

  nonisolated func stopSpeech(fadeMs: Double, seq: Int) {
    controls.stop(before: seq)
    Task { await self.speaker.stop(fadeMs: max(0, fadeMs), seq: seq) }
  }

  private func applyMute() {
    guard let input = audio?.inputNode, input.isVoiceProcessingEnabled else { return }
    input.isVoiceProcessingInputMuted = controls.muted
  }

  /// On an agent call, t3-voip-call sets the category on answer and CallKit activates the session.
  private func activateSession() throws {
    guard !callKitOwnsAudioSession else { return }
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
    try session.setActive(true)
  }

  private func buildAudio() async throws {
    let engine = AVAudioEngine()
    // Voice processing must be switched on while the engine is stopped, before reading the input format.
    try engine.inputNode.setVoiceProcessingEnabled(true)
    try await run(engine)
    audio = engine
    engineObserver = NotificationCenter.default.addObserver(
      forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
    ) { [weak self] _ in
      Task { await self?.engineConfigurationChanged(engine) }
    }
  }

  /// Right after a route change or voice processing reconfigures the session, the input can read
  /// 0 Hz for a moment, so wait it out.
  private func run(_ engine: AVAudioEngine) async throws {
    let input = engine.inputNode
    input.removeTap(onBus: 0)
    var format = input.outputFormat(forBus: 0)
    for _ in 0..<20 where format.sampleRate == 0 || format.channelCount == 0 {
      try await Task.sleep(nanoseconds: 100_000_000)
      format = input.outputFormat(forBus: 0)
    }
    guard format.sampleRate > 0, format.channelCount > 0, let mic = MicConverter(from: format) else {
      throw VoiceModeError.noInput
    }
    let controls = self.controls
    let ring = self.ring
    let levels = self.levels
    let recorder = self.recorder
    let sink = listener.input
    let sampleRate = format.sampleRate
    input.installTap(onBus: 0, bufferSize: 4096, format: format) { buffer, when in
      let muted = controls.muted
      guard let samples = mic.convert(buffer, silence: muted) else { return }
      let capturedMs =
        when.isHostTimeValid ? hostMs(when.hostTime) : nowMs() - Double(buffer.frameLength) / sampleRate * 1000
      if muted { levels.silence() } else { levels.hear(samples, atMs: capturedMs) }
      sink.yield(.audio(samples, start: ring.append(samples, atMs: capturedMs)))
      recorder.append(samples, atMs: capturedMs)
    }
    input.isVoiceProcessingInputMuted = controls.muted
    await speaker.attach(engine)
    engine.prepare()
    try engine.start()
  }

  private func teardownAudio() async {
    if let engineObserver { NotificationCenter.default.removeObserver(engineObserver) }
    engineObserver = nil
    guard let engine = audio else { return }
    audio = nil
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    levels.silence()
    await speaker.attach(nil)
  }

  private func recover() async {
    guard running else { return }
    await teardownAudio()
    do {
      try activateSession()
      try await buildAudio()
      await applyRoute()
    } catch {
      if running { events.error("engine_restart_failed", error) }
    }
  }

  /// The engine stops itself when its I/O format changes, for example on a new route or when voice
  /// processing reconfigures the session. A new engine then reads a 0 Hz mic, so restart this one
  /// once iOS settles, and rebuild only if that keeps failing.
  private func engineConfigurationChanged(_ engine: AVAudioEngine) async {
    guard engine === audio, running, restart == nil else { return }
    let task = Task { await self.restartInPlace(engine) }
    restart = task
    await task.value
    restart = nil
    settling?.cancel()
  }

  private func restartInPlace(_ engine: AVAudioEngine) async {
    for attempt in 1...3 {
      try? await Task.sleep(nanoseconds: UInt64(attempt) * 250_000_000)
      guard engine === audio, running else { return }
      if engine.isRunning { return await applyRoute() }
      do {
        try activateSession()
        try await run(engine)
        return await applyRoute()
      } catch {
        events.error("engine_restart_retry", error)
      }
    }
    await recover()
  }

  private func observeSession() {
    let center = NotificationCenter.default
    let session = AVAudioSession.sharedInstance()
    sessionObservers = [
      center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) {
        [weak self] note in
        let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        guard let raw, let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        Task { await self?.interrupted(began: type == .began) }
      },
      center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: nil) {
        [weak self] _ in
        Task { await self?.applyRoute() }
      },
      center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil) {
        [weak self] _ in
        Task { await self?.recover() }
      },
    ]
  }

  private func interrupted(began: Bool) async {
    events.send("interruption", ["phase": began ? "began" : "ended"])
    if began { return levels.silence() }
    guard let engine = audio else { return await recover() }
    await engineConfigurationChanged(engine)
  }

  private func applyRoute(chosen: Bool = false) async {
    guard running, let audio else { return }
    // Once CallKit or Siri takes the audio, the session can report another app's route.
    if callKitOwnsAudioSession, !chosen, !audio.isRunning { return }
    let output: AVAudioSession.Port?
    do {
      output = try routeSpeaker(controls.speaker, chosen: chosen)
    } catch {
      events.error("speaker_failed", error)
      output = AVAudioSession.sharedInstance().currentRoute.outputs.first?.portType
    }
    await setProximityMonitoring(output == .builtInReceiver)
    events.send("route", ["output": output?.rawValue ?? "none"])
  }

  /// Overrides only when the route has drifted from the choice: each override posts a route change
  /// that calls back here, and a device with no earpiece stays on the speaker either way.
  private func routeSpeaker(_ on: Bool, chosen: Bool) throws -> AVAudioSession.Port? {
    let session = AVAudioSession.sharedInstance()
    let output = { session.currentRoute.outputs.first?.portType }
    let owner: RouteOwner = callKitOwnsAudioSession ? .callKit(chosen: chosen) : .app(overridden: speakerOverride)
    if let toSpeaker = owner.speakerOverride(wanted: on, onSpeaker: output() == .builtInSpeaker) {
      try session.overrideOutputAudioPort(toSpeaker ? .speaker : .none)
      if case .app = owner { speakerOverride = toSpeaker }
    }
    return output()
  }

  private func leaveRoute() async {
    _ = try? routeSpeaker(false, chosen: true)
    await setProximityMonitoring(false)
  }

  private func setProximityMonitoring(_ on: Bool) async {
    await MainActor.run { UIDevice.current.isProximityMonitoringEnabled = on }
  }
}

final class MicConverter: @unchecked Sendable {
  static let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!
  private let converter: AVAudioConverter
  private let ratio: Double

  init?(from input: AVAudioFormat) {
    guard let converter = AVAudioConverter(from: input, to: Self.format) else { return nil }
    converter.downmix = true
    self.converter = converter
    ratio = Self.format.sampleRate / input.sampleRate
  }

  func convert(_ buffer: AVAudioPCMBuffer, silence: Bool) -> [Float]? {
    let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 32
    guard let output = AVAudioPCMBuffer(pcmFormat: Self.format, frameCapacity: capacity) else { return nil }
    var supplied = false
    var error: NSError?
    let status = converter.convert(to: output, error: &error) { _, state in
      if supplied {
        state.pointee = .noDataNow
        return nil
      }
      supplied = true
      state.pointee = .haveData
      return buffer
    }
    guard status != .error, output.frameLength > 0, let channel = output.floatChannelData?[0] else { return nil }
    let count = Int(output.frameLength)
    return silence ? [Float](repeating: 0, count: count) : Array(UnsafeBufferPointer(start: channel, count: count))
  }
}

final class MicLevelEvents: @unchecked Sendable {
  private let lock = NSLock()
  private let events: EventSink
  private var quiet = true

  init(_ events: EventSink) {
    self.events = events
  }

  func hear(_ samples: [Float], atMs: Double) {
    let windows = MicLevel.windows(samples, atMs: atMs)
    lock.withLock {
      quiet = false
      for window in windows {
        events.send("micLevel", ["level": Double(window.level), "atMs": window.atMs])
      }
    }
  }

  func silence() {
    lock.withLock {
      guard !quiet else { return }
      quiet = true
      events.send("micLevel", ["level": 0.0, "atMs": nowMs()])
    }
  }
}

final class DownloadProgressEvents: @unchecked Sendable {
  private let lock = NSLock()
  private let events: EventSink
  private var last: (String, Int)?

  init(_ events: EventSink) {
    self.events = events
  }

  func report(_ part: String, _ fraction: Double) {
    let percent = Int(fraction * 100)
    let changed = lock.withLock { () -> Bool in
      if let last, last.0 == part, percent <= last.1 { return false }
      last = (part, percent)
      return true
    }
    guard changed else { return }
    send("downloading", part: part, fraction: Double(percent) / 100)
  }

  func finish(_ state: String) {
    send(state, part: nil, fraction: state == "ready" ? 1 : 0)
  }

  private func send(_ state: String, part: String?, fraction: Double) {
    events.send("models", [
      "state": state, "part": part.map { $0 as Any } ?? NSNull(), "fraction": fraction,
    ])
  }
}
