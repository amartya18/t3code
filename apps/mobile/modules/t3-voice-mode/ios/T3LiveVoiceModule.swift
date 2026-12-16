import ExpoModulesCore
#if canImport(WebRTC)
import AVFoundation
import UIKit
import WebRTC
#endif

public final class T3LiveVoiceModule: Module {
  #if canImport(WebRTC)
  private var call: LiveCall?
  #endif

  public func definition() -> ModuleDefinition {
    Name("T3LiveVoice")
    #if canImport(WebRTC)
    Events("state", "micLevel", "diagnostic")

    AsyncFunction("start") { (id: String) in
      self.call?.close()
      let call = LiveCall { [weak self] name, body in
        guard let self, self.call?.id == id else { return }
        self.sendEvent(name, body.merging(["id": id]) { current, _ in current })
      }
      self.call = call
      call.start(id)
    }.runOnQueue(.main)

    AsyncFunction("answer") { (id: String, sdp: String) in
      if self.call?.id == id { self.call?.answer(sdp) }
    }.runOnQueue(.main)

    AsyncFunction("audio") { (id: String, muted: Bool, speaker: Bool) in
      if self.call?.id == id { self.call?.audio(muted: muted, speaker: speaker) }
    }.runOnQueue(.main)

    AsyncFunction("stop") { (id: String) -> [String: Any] in
      guard self.call?.id == id else { return [:] }
      let final = self.call?.close() ?? [:]
      self.call = nil
      return final
    }.runOnQueue(.main)

    OnDestroy {
      let call = self.call
      DispatchQueue.main.async { call?.close() }
    }
    #endif
  }
}

#if canImport(WebRTC)
private func elapsedMs(since start: CFTimeInterval) -> Int {
  Int((CACurrentMediaTime() - start) * 1000)
}

private func code(_ value: Any?) -> String? {
  guard let text = value as? String, !text.isEmpty, text.count <= 64,
        text.allSatisfy({ $0.isLetter || $0.isNumber || "_.-".contains($0) })
  else { return nil }
  return text
}

private func name(_ state: RTCPeerConnectionState) -> String {
  switch state {
  case .new: return "new"
  case .connecting: return "connecting"
  case .connected: return "connected"
  case .disconnected: return "disconnected"
  case .failed: return "failed"
  case .closed: return "closed"
  @unknown default: return "unknown"
  }
}

private func name(_ state: RTCIceConnectionState) -> String {
  switch state {
  case .new: return "new"
  case .checking: return "checking"
  case .connected: return "connected"
  case .completed: return "completed"
  case .failed: return "failed"
  case .disconnected: return "disconnected"
  case .closed: return "closed"
  case .count: return "count"
  @unknown default: return "unknown"
  }
}

private func name(_ state: RTCDataChannelState) -> String {
  switch state {
  case .connecting: return "connecting"
  case .open: return "open"
  case .closing: return "closing"
  case .closed: return "closed"
  @unknown default: return "unknown"
  }
}

/// Counters from WebRTC's statistics, with no addresses, ids or audio.
private struct Media {
  var sent = 0
  var sentAt: CFTimeInterval?
  var received = 0
  var lost = 0
  var concealed = 0.0
  var samples = 0.0
  var jitterMs = 0
  var energy: (total: Double, duration: Double)?
  var level = 0.0

  mutating func read(_ report: RTCStatisticsReport) {
    for stat in report.statistics.values where stat.values["kind"] as? String == "audio" {
      let value = { (key: String) in (stat.values[key] as? NSNumber)?.doubleValue ?? 0 }
      switch stat.type {
      case "media-source":
        let total = value("totalAudioEnergy")
        let duration = value("totalSamplesDuration")
        if let last = energy, duration > last.duration {
          level = ((total - last.total) / (duration - last.duration)).squareRoot()
        }
        energy = (total, duration)
      case "outbound-rtp":
        let packets = Int(value("packetsSent"))
        if packets > sent { sentAt = CACurrentMediaTime() }
        sent = packets
      case "inbound-rtp":
        received = Int(value("packetsReceived"))
        lost = Int(value("packetsLost"))
        concealed = value("concealedSamples")
        samples = value("totalSamplesReceived")
        jitterMs = Int(value("jitter") * 1000)
      default: break
      }
    }
  }
}

private final class LiveCall: NSObject, RTCPeerConnectionDelegate, RTCDataChannelDelegate {
  private static let factory: RTCPeerConnectionFactory = {
    RTCSetMinDebugLogLevel(.none)
    RTCInitializeSSL()
    return RTCPeerConnectionFactory()
  }()

  private let emit: (String, [String: Any]) -> Void
  private(set) var id = ""
  private var peer: RTCPeerConnection?
  private var channel: RTCDataChannel?
  private var track: RTCAudioTrack?
  private var muted = true
  private var interrupted = false
  private var speaker = false
  private var closed = false
  private let startedAt = CACurrentMediaTime()
  private var media = Media()
  private var routeError: String?
  private var timer: Timer?
  private var ticks = 0

  init(emit: @escaping (String, [String: Any]) -> Void) {
    self.emit = emit
  }

  func start(_ id: String) {
    self.id = id
    AVAudioApplication.requestRecordPermission { [weak self] allowed in
      DispatchQueue.main.async {
        guard let self, !self.closed else { return }
        if allowed { self.connect() } else { self.fail("denied") }
      }
    }
  }

  private func connect() {
    let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
    let config = RTCConfiguration()
    config.sdpSemantics = .unifiedPlan
    let factory = Self.factory
    guard let peer = factory.peerConnection(with: config, constraints: constraints, delegate: self)
    else { return fail("setup") }
    self.peer = peer
    let track = factory.audioTrack(with: factory.audioSource(with: constraints), trackId: "mic")
    self.track = track
    track.isEnabled = !muted
    guard peer.add(track, streamIds: ["voice"]) != nil,
          let events = peer.dataChannel(forLabel: "oai-events", configuration: RTCDataChannelConfiguration())
    else { return fail("setup") }
    channel = events
    events.delegate = self
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(interruption), name: AVAudioSession.interruptionNotification, object: nil)
    center.addObserver(self, selector: #selector(routeChanged), name: AVAudioSession.routeChangeNotification, object: nil)
    peer.offer(for: constraints) { [weak self] offer, error in
      DispatchQueue.main.async {
        guard let self, !self.closed else { return }
        guard let offer, error == nil else { return self.fail("offer", error) }
        peer.setLocalDescription(offer) { [weak self] error in
          DispatchQueue.main.async {
            guard let self, !self.closed else { return }
            if let error { return self.fail("offer", error) }
            self.emit("state", ["state": "offer", "offer": offer.sdp])
          }
        }
      }
    }
    timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.poll() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 600) { [weak self] in self?.fail("cap") }
    DispatchQueue.main.asyncAfter(deadline: .now() + 35) { [weak self] in
      guard let self, !self.closed, self.peer?.connectionState != .connected else { return }
      self.fail("connect timeout")
    }
  }

  private func poll() {
    guard let peer, !closed else { return }
    ticks += 1
    let animate = !muted && !interrupted && UIApplication.shared.applicationState == .active
    let log = ticks % 50 == 0
    guard animate || log else { return }
    peer.statistics { [weak self] report in
      DispatchQueue.main.async {
        guard let self, !self.closed else { return }
        self.media.read(report)
        if animate && !self.muted && !self.interrupted {
          self.emit("micLevel", ["level": self.media.level, "atMs": Date().timeIntervalSince1970 * 1000])
        }
        if log { self.emit("diagnostic", self.snapshot("stats")) }
      }
    }
  }

  private func snapshot(_ kind: String) -> [String: Any] {
    let session = AVAudioSession.sharedInstance()
    let route = session.currentRoute
    let peerState: String = peer.map { name($0.connectionState) } ?? "none"
    let iceState: String = peer.map { name($0.iceConnectionState) } ?? "none"
    let channelState: String = channel.map { name($0.readyState) } ?? "none"
    let outputs: [String] = route.outputs.map { $0.portType.rawValue }
    let inputs: [String] = route.inputs.map { $0.portType.rawValue }
    var body: [String: Any] = [
      "kind": kind,
      "elapsedMs": elapsedMs(since: startedAt),
      "peer": peerState,
      "ice": iceState,
      "channel": channelState,
      "muted": muted,
      "interrupted": interrupted,
      "speaker": speaker,
      "packetsSent": media.sent,
      "packetsReceived": media.received,
      "packetsLost": media.lost,
      "jitterMs": media.jitterMs,
      "outputs": outputs,
      "inputs": inputs,
      "mode": session.mode.rawValue,
      "sampleRate": Int(session.sampleRate),
    ]
    if let sentAt = media.sentAt { body["sentAgoMs"] = Int((CACurrentMediaTime() - sentAt) * 1000) }
    if media.samples > 0 { body["concealedPercent"] = Int(media.concealed / media.samples * 100) }
    if let routeError { body["routeError"] = routeError }
    return body
  }

  func answer(_ sdp: String) {
    peer?.setRemoteDescription(RTCSessionDescription(type: .answer, sdp: sdp)) { [weak self] error in
      if let error { DispatchQueue.main.async { self?.fail("answer", error) } }
    }
  }

  func audio(muted: Bool, speaker: Bool) {
    self.muted = muted
    track?.isEnabled = !muted && !interrupted
    if muted { emit("micLevel", ["level": 0.0, "atMs": Date().timeIntervalSince1970 * 1000]) }
    if self.speaker != speaker {
      self.speaker = speaker
      route()
    }
  }

  @objc private func routeChanged(_ note: Notification) {
    let reason = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.closed else { return }
      self.updateProximity()
      var body = self.snapshot("route")
      body["reason"] = reason.map { Int($0) } ?? -1
      self.emit("diagnostic", body)
      guard self.speaker,
        !AVAudioSession.sharedInstance().currentRoute.outputs.contains(where: { $0.portType == .builtInSpeaker })
      else { return }
      self.route()
    }
  }

  private func route() {
    guard peer?.connectionState == .connected, !interrupted else { return }
    let session = RTCAudioSession.sharedInstance()
    session.lockForConfiguration()
    defer { session.unlockForConfiguration() }
    do {
      try session.overrideOutputAudioPort(speaker ? .speaker : .none)
      routeError = nil
    } catch {
      let failure = error as NSError
      routeError = "\(failure.domain) \(failure.code)"
      emit("diagnostic", snapshot("route failed"))
    }
    updateProximity()
  }

  private func updateProximity() {
    let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
    UIDevice.current.isProximityMonitoringEnabled =
      !interrupted && outputs.contains(where: { $0.portType == .builtInReceiver })
  }

  @objc private func interruption(_ note: Notification) {
    guard let value = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt else { return }
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.closed else { return }
      self.interrupted = value == AVAudioSession.InterruptionType.began.rawValue
      self.updateProximity()
      self.track?.isEnabled = !self.interrupted && !self.muted
      if self.interrupted { self.emit("micLevel", ["level": 0.0, "atMs": Date().timeIntervalSince1970 * 1000]) }
      self.emit("diagnostic", self.snapshot(self.interrupted ? "interrupted" : "resumed"))
      self.updateConnection()
    }
  }

  private func updateConnection() {
    guard peer?.connectionState == .connected else { return }
    route()
    emit("state", ["state": interrupted ? "paused" : "connected", "offer": ""])
  }

  @discardableResult
  func close(_ kind: String = "stopped") -> [String: Any] {
    guard !closed else { return [:] }
    let final = snapshot(kind)
    closed = true
    timer?.invalidate()
    timer = nil
    UIDevice.current.isProximityMonitoringEnabled = false
    NotificationCenter.default.removeObserver(self)
    track?.isEnabled = false
    channel?.delegate = nil
    channel?.close()
    peer?.delegate = nil
    peer?.close()
    peer = nil
    track = nil
    channel = nil
    return final
  }

  private func fail(_ reason: String, _ error: Error? = nil, event: [String: Any] = [:]) {
    guard !closed else { return }
    var final = close("failed")
    final["reason"] = reason
    if let error = error as NSError? { final["error"] = "\(error.domain) \(error.code)" }
    final.merge(event) { current, _ in current }
    emit("diagnostic", final)
    emit("state", ["state": reason == "denied" ? "denied" : "ended", "offer": ""])
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCPeerConnectionState) {
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.closed else { return }
      self.emit("diagnostic", self.snapshot("peer \(name(newState))"))
      switch newState {
      case .connected: self.updateConnection()
      case .failed, .closed: self.fail("peer \(name(newState))")
      default: break
      }
    }
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.closed else { return }
      self.emit("diagnostic", self.snapshot("ice \(name(newState))"))
    }
  }

  func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {
    let state = dataChannel.readyState
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.closed else { return }
      self.emit("diagnostic", self.snapshot("channel \(name(state))"))
      if state == .closed { self.fail("channel closed") }
    }
  }

  func dataChannel(_ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {
    guard let event = try? JSONSerialization.jsonObject(with: buffer.data) as? [String: Any],
          let type = event["type"] as? String else { return }
    let model = (event["session"] as? [String: Any])?["model"] as? String
    if type == "error" || type.contains("limit_reached") || type.contains("quota_exceeded")
      || (model != nil && model != "gpt-live-1.1-codex") {
      let error = event["error"] as? [String: Any]
      var detail: [String: Any] = ["event": code(type) ?? "unknown"]
      if let value = code(error?["type"]) { detail["errorType"] = value }
      if let value = code(error?["code"]) { detail["errorCode"] = value }
      if model != nil, model != "gpt-live-1.1-codex" { detail["model"] = code(model) ?? "unknown" }
      DispatchQueue.main.async { [weak self] in self?.fail("server event", event: detail) }
    }
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
  func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {}
}
#endif
