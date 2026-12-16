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
    Events("state")

    AsyncFunction("start") { (id: String) in
      self.call?.close()
      let call = LiveCall { [weak self] state, offer in
        guard let self, self.call?.id == id else { return }
        self.sendEvent("state", ["id": id, "state": state, "offer": offer])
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

    AsyncFunction("stop") { (id: String) in
      if self.call?.id == id {
        self.call?.close()
        self.call = nil
      }
    }.runOnQueue(.main)

    OnDestroy {
      let call = self.call
      DispatchQueue.main.async { call?.close() }
    }
    #endif
  }
}

#if canImport(WebRTC)
private final class LiveCall: NSObject, RTCPeerConnectionDelegate, RTCDataChannelDelegate {
  private static let factory: RTCPeerConnectionFactory = {
    RTCSetMinDebugLogLevel(.none)
    RTCInitializeSSL()
    return RTCPeerConnectionFactory()
  }()

  private let emit: (String, String) -> Void
  private(set) var id = ""
  private var peer: RTCPeerConnection?
  private var channel: RTCDataChannel?
  private var track: RTCAudioTrack?
  private var muted = true
  private var interrupted = false
  private var speaker = false
  private var closed = false

  init(emit: @escaping (String, String) -> Void) {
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
    else { return fail() }
    self.peer = peer
    let track = factory.audioTrack(with: factory.audioSource(with: constraints), trackId: "mic")
    self.track = track
    track.isEnabled = !muted
    guard peer.add(track, streamIds: ["voice"]) != nil,
          let events = peer.dataChannel(forLabel: "oai-events", configuration: RTCDataChannelConfiguration())
    else { return fail() }
    channel = events
    events.delegate = self
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(interruption), name: AVAudioSession.interruptionNotification, object: nil)
    center.addObserver(self, selector: #selector(routeChanged), name: AVAudioSession.routeChangeNotification, object: nil)
    peer.offer(for: constraints) { [weak self] offer, error in
      DispatchQueue.main.async {
        guard let self, !self.closed else { return }
        guard let offer, error == nil else { return self.fail() }
        peer.setLocalDescription(offer) { [weak self] error in
          DispatchQueue.main.async {
            guard let self, !self.closed else { return }
            if error != nil { return self.fail() }
            self.emit("offer", offer.sdp)
          }
        }
      }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 600) { [weak self] in self?.fail() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 35) { [weak self] in
      guard let self, !self.closed, self.peer?.connectionState != .connected else { return }
      self.fail()
    }
  }

  func answer(_ sdp: String) {
    peer?.setRemoteDescription(RTCSessionDescription(type: .answer, sdp: sdp)) { [weak self] error in
      if error != nil { DispatchQueue.main.async { self?.fail() } }
    }
  }

  func audio(muted: Bool, speaker: Bool) {
    self.muted = muted
    track?.isEnabled = !muted && !interrupted
    if self.speaker != speaker {
      self.speaker = speaker
      route()
    }
  }

  @objc private func routeChanged(_ note: Notification) {
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.closed else { return }
      self.updateProximity()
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
    try? session.overrideOutputAudioPort(speaker ? .speaker : .none)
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
      self.updateConnection()
    }
  }

  private func updateConnection() {
    guard peer?.connectionState == .connected else { return }
    route()
    emit(interrupted ? "paused" : "connected", "")
  }

  func close() {
    guard !closed else { return }
    closed = true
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
  }

  private func fail(_ reason: String = "ended") {
    guard !closed else { return }
    close()
    emit(reason, "")
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCPeerConnectionState) {
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.closed else { return }
      switch newState {
      case .connected: self.updateConnection()
      case .failed, .closed: self.fail()
      default: break
      }
    }
  }

  func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {
    if dataChannel.readyState == .closed { DispatchQueue.main.async { [weak self] in self?.fail() } }
  }

  func dataChannel(_ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {
    guard let event = try? JSONSerialization.jsonObject(with: buffer.data) as? [String: Any],
          let type = event["type"] as? String else { return }
    let model = (event["session"] as? [String: Any])?["model"] as? String
    if type == "error" || type.contains("limit_reached") || type.contains("quota_exceeded")
      || (model != nil && model != "gpt-live-1.1-codex") {
      DispatchQueue.main.async { [weak self] in self?.fail() }
    }
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
  func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {}
}
#endif
