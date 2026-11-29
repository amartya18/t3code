import AVFoundation
@_implementationOnly import FluidAudio
import Foundation

extension VoiceEngine {
  private static let timingSentences = [
    "Sure, I can do that.", "The build finished without any errors.", "Want me to open the pull request now?",
    "Okay. I opened the pull request, and the checks are running now.",
  ]

  /// Short acknowledgements to run-on sentences near Paradee's 510-phoneme limit, as a voice agent replies.
  private static let soakTexts = [
    "Done.", "Sure.", "On it.", "Yes, that worked.", "Okay, give me a second.",
    "The build finished without any errors.", "Want me to open the pull request now?",
    "I found the bug: the timer never resets after a failed request, so the retry fires twice.",
    "Three tests failed on CI, all in the voice settings file, and they look like snapshot drift rather than a real regression.",
    "Okay. I pushed the branch, opened pull request forty two, and asked for a review from the mobile team.",
    "The server is back up on laptop13, and T3 Code reconnected on its own after about twelve seconds.",
    "Run P stack on the voice branch, then check the stack on my laptop before you merge anything.",
    "It's 4:35 PM, the deploy took 7 minutes and 12 seconds, and memory peaked at 1.8 gigabytes, which is about 20% higher than last week.",
    "Here's the short version: the download used to fetch the old voice model, its vocoder in two "
      + "precisions and a voice pack, which added up to almost ninety megabytes, but now it only pulls the eight million "
      + "parameter Paradee models, the grapheme to phoneme model, and the American English lexicon, so the whole speech side "
      + "is under thirty megabytes and the first call can start much sooner on a slow connection.",
    "I looked through the crash logs from the last three days, and every one of them has the same shape, a stack overflow "
      + "inside the neural network library on the Core ML worker thread, which only happens when the vocoder runs on the "
      + "processor instead of the graphics chip, and that is exactly the path the phone takes when the app is in the background "
      + "or the screen is locked, so the fix is to switch to a model that is small enough to run on the processor safely.",
    "Before you head out, a quick summary of today: the earpiece routing is fixed, the call controls now show the right "
      + "state after an interruption, the pill keeps its timer when you minimize the call, the session settings remember your "
      + "voice and model, and the only thing left open is the background speech test, which needs a real phone and about an hour.",
  ]

  /// `dumpTo` keeps the 16 kHz audio for off-device comparison.
  func selfTest(dumpTo folder: URL? = nil) async throws -> String {
    let config = try requireConfig()
    let sentence = "Ask Paradee to check the Tailscale link before FluidAudio downloads Parakeet."
    let words = ["Paradee", "Tailscale", "FluidAudio", "Parakeet", "T3 Code"]
    let termsSentence = "Run P stack on laptop13 for T3, then check the stack on my laptop."
    let terms = [
      VocabularyTerm(text: "T3", aliases: ["T three", "tee three"], minSimilarity: 0.85),
      VocabularyTerm(text: "laptop13", aliases: ["laptop thirteen"], minSimilarity: 0.85),
      VocabularyTerm(text: "pstack", aliases: ["P stack", "pee stack"], minSimilarity: 0.85),
    ]
    var report: [String: Any] = [
      "os": ProcessInfo.processInfo.operatingSystemVersionString,
      "models": ModelStore.status(config),
      "expected": sentence,
      "words": words,
    ]
    guard ModelStore.isReady(config) else {
      report["ok"] = false
      return try selfTestJSON(report)
    }
    var errors: [String: String] = [:]
    var mark = Date()
    func lap() -> Int {
      defer { mark = Date() }
      return Int(Date().timeIntervalSince(mark) * 1000)
    }

    let footprintBefore = footprintMB()
    do {
      report["prepareMs"] = try await prepare()
    } catch {
      errors["prepare"] = String(describing: error)
    }
    report["footprintMB"] = ["before": footprintBefore, "prepared": footprintMB()]
    do {
      report["paradeeThreads"] = try await speaker.paradeeThreads()
    } catch {
      errors["paradeeThreads"] = String(describing: error)
    }

    var sentences: [[String: Any]] = []
    for (index, line) in Self.timingSentences.enumerated() {
      do {
        _ = lap()
        let raw = try await speaker.synthesize(line)
        let synthMs = lap()
        let played = Silence.trimmed(raw)
        guard !played.isEmpty else { throw VoiceModeError.make("bad_audio", "Paradee returned no audio.") }
        sentences.append([
          "synthMs": synthMs, "rawMs": raw.count / 24, "playedMs": played.count / 24,
          "msPerAudioSecond": synthMs * 24_000 / played.count,
        ])
        if let folder {
          try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
          try raw.withUnsafeBufferPointer { Data(buffer: $0) }
            .write(to: folder.appendingPathComponent("paradee-\(index)-24k-f32le.raw"))
        }
      } catch {
        errors["tts.sentence\(index)"] = String(describing: error)
      }
    }
    report["paradeeSentences"] = sentences
    do {
      var phonemes: [String: String] = [:]
      for word in ["pstack", "P stack", "T3", "laptop13"] { phonemes[word] = try await speaker.phonemes(word) }
      report["phonemes"] = phonemes
    } catch {
      errors["phonemes"] = String(describing: error)
    }
    _ = lap()

    var speech: [Float] = []
    do {
      let spoken = try await speaker.synthesize(sentence)
      report["synthMs"] = lap()
      speech = try resampled(Silence.trimmed(spoken))
      report["audioMs"] = speech.count / 16
    } catch {
      errors["tts"] = String(describing: error)
    }

    let lead = [Float](repeating: 0, count: 8_000)
    let trail = [Float](repeating: 0, count: 16_000)
    let heard = lead + speech + trail
    do {
      let vad = try SileroVad.load()
      report["vadLoadMs"] = lap()
      var gate = SpeechGate(settings: config.vad)
      var frames: [Double] = []
      var changes: [[String: Any]] = []
      var voiced: (from: Int, decidedAt: Int)?
      let frame = SileroVad.frameSamples
      for start in stride(from: 0, through: heard.count - frame, by: frame) {
        let window = heard[start..<start + frame]
        let probability = try vad.probability(window)
        frames.append((Double(probability) * 1000).rounded() / 1000)
        let energy = window.reduce(0) { $0 + Double($1 * $1) }
        if let change = gate.push(start: start, count: frame, probability: probability, energy: energy) {
          changes.append(["speaking": change.speaking, "ms": change.sample / 16, "level": Double(change.level)])
          if change.speaking, voiced == nil { voiced = (from: change.sample, decidedAt: start + frame) }
        }
      }
      report["vadMs"] = lap()
      report["vadFrames"] = frames
      report["vadChanges"] = changes
      report["vadSpeechFromMs"] = lead.count / 16
      if let voiced {
        // The wave's default floor plus active level in callWave.ts.
        let activeRms = 0.008
        let chunk = 1_600
        let lit = stride(from: 0, to: heard.count, by: chunk).first { start in
          MicLevel.windows(Array(heard[start..<min(start + chunk, heard.count)]), atMs: 0)
            .contains { Double($0.level) > activeRms }
        }
        let vadDelivered = (voiced.decidedAt + chunk - 1) / chunk * chunk
        report["meterActiveRms"] = activeRms
        report["tapChunkMs"] = chunk / 16
        report["vadReactMs"] = (vadDelivered - voiced.from) / 16
        if let lit { report["meterReactMs"] = (lit + chunk - voiced.from) / 16 }
      }
    } catch {
      errors["vad"] = String(describing: error)
    }

    do {
      try await turn.load()
      report["turnLoadMs"] = lap()
      var scores: [String: Double] = [:]
      scores["silence"] = Double(try await turn.probability(trail))
      if !speech.isEmpty {
        let sentence = try await turn.probability(speech + trail.prefix(3_200))
        let firstHalf = try await turn.probability(Array(speech.prefix(speech.count / 2)))
        scores["sentence"] = Double(sentence)
        scores["firstHalf"] = Double(firstHalf)
      }
      report["turnMs"] = lap()
      report["turn"] = scores
    } catch {
      errors["turn"] = String(describing: error)
    }

    if !speech.isEmpty {
      do {
        try await transcriber.load()
        report["asrLoadMs"] = lap()
        let previous = await transcriber.vocabulary
        try await transcriber.setVocabulary([])
        report["transcript"] = try await transcriber.transcribe(speech).text
        report["transcribeMs"] = lap()
        try await transcriber.setVocabulary(words.map { VocabularyTerm(text: $0) })
        report["vocabLoadMs"] = lap()
        report["vocabTranscript"] = try await transcriber.transcribe(speech).text
        report["vocabTranscribeMs"] = lap()

        let termsSpeech = try await resampled(Silence.trimmed(speaker.synthesize(termsSentence)))
        try await transcriber.setVocabulary([])
        let plain = try await transcriber.transcribe(termsSpeech)
        try await transcriber.setVocabulary(terms)
        let boosted = try await transcriber.transcribe(termsSpeech)
        let termsReport: [String: Any] = [
          "spoken": termsSentence,
          "plain": plain.text,
          "boosted": boosted.text,
          "replaced": boosted.replaced.map { "\($0.from) -> \($0.to)" },
        ]
        report["terms"] = termsReport
        try await transcriber.setVocabulary(previous)
      } catch {
        errors["asr"] = String(describing: error)
      }
    }

    report["route"] = await routeCheck(config)

    if let folder {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      try heard.withUnsafeBufferPointer { Data(buffer: $0) }.write(to: folder.appendingPathComponent("heard-16k-f32le.raw"))
    }
    report["errors"] = errors
    let transcript = report["transcript"] as? String ?? ""
    let started = (report["vadChanges"] as? [[String: Any]])?.contains { $0["speaking"] as? Bool == true } ?? false
    let prepared = (report["prepareMs"] as? [String: Int])?.count == 4
    let onThread = (report["paradeeThreads"] as? [String: String])?["preferred"] == ParadeeExecutor.threadName
    report["ok"] =
      errors.isEmpty && prepared && onThread && !transcript.isEmpty && started && report["meterReactMs"] != nil
    return try selfTestJSON(report)
  }

  /// Synthesizes `soakTexts` back to back for `minutes`, printing progress each minute so a crash leaves a trail.
  func soak(minutes: Double) async throws -> String {
    let config = try requireConfig()
    guard ModelStore.isReady(config) else { throw VoiceModeError.modelsMissing }
    let footprintBefore = footprintMB()
    _ = try await prepare()
    let footprintPrepared = footprintMB()
    var phonemeCounts: [Int] = []
    for text in Self.soakTexts {
      let phonemes = try await speaker.phonemes(text)
      phonemeCounts.append(phonemes.unicodeScalars.count)
    }
    var synthMs: [Double] = []
    var msPerSecond: [Double] = []
    var failures: [String] = []
    var rawSeconds = 0.0
    var playedSeconds = 0.0
    let began = Date()
    var printed = began
    var sentence = 0
    var curve: [[String: Int]] = []
    while Date().timeIntervalSince(began) < minutes * 60 {
      let text = Self.soakTexts[sentence % Self.soakTexts.count]
      sentence += 1
      let started = Date()
      do {
        let raw = try await speaker.synthesize(text)
        let ms = Date().timeIntervalSince(started) * 1000
        let played = Silence.trimmed(raw)
        synthMs.append(ms)
        rawSeconds += Double(raw.count) / 24_000
        playedSeconds += Double(played.count) / 24_000
        if !played.isEmpty { msPerSecond.append(ms * 24_000 / Double(played.count)) }
      } catch {
        failures.append("\(sentence): \(error)")
      }
      if Date().timeIntervalSince(printed) >= 60 {
        printed = Date()
        let elapsed = Int(printed.timeIntervalSince(began) / 60)
        let footprint = footprintMB()
        print("T3_VOICE_SOAK_PROGRESS \(elapsed) min, \(sentence) sentences, \(failures.count) failures, \(footprint) MB")
        fflush(stdout)
        if elapsed % 5 == 0 { curve.append(["minute": elapsed, "sentences": sentence, "mb": footprint]) }
      }
    }
    func stats(_ values: [Double]) -> [String: Double] {
      let sorted = values.sorted()
      guard !sorted.isEmpty else { return [:] }
      let at = { (q: Double) in (sorted[min(sorted.count - 1, Int(Double(sorted.count) * q))] * 10).rounded() / 10 }
      return ["median": at(0.5), "p90": at(0.9), "max": sorted[sorted.count - 1].rounded()]
    }
    return try selfTestJSON([
      "minutes": Date().timeIntervalSince(began) / 60,
      "sentences": sentence,
      "failures": failures.count,
      "failureSamples": Array(failures.prefix(5)),
      "synthMs": stats(synthMs),
      "msPerAudioSecond": stats(msPerSecond),
      "rawAudioSeconds": rawSeconds.rounded(),
      "playedAudioSeconds": playedSeconds.rounded(),
      "phonemes": ["min": phonemeCounts.min() ?? 0, "max": phonemeCounts.max() ?? 0],
      "footprintMB": ["before": footprintBefore, "prepared": footprintPrepared, "after": footprintMB()],
      "footprintEvery5Min": curve,
      "os": ProcessInfo.processInfo.operatingSystemVersionString,
    ])
  }

  /// The simulator may have a single route; the output after each toggle is reported, not asserted.
  private func routeCheck(_ config: VoiceConfig) async -> [String: Any] {
    let session = AVAudioSession.sharedInstance()
    var result: [String: Any] = [:]
    do {
      try activateSession(config)
      result["before"] = session.currentRoute.outputs.first?.portType.rawValue ?? "none"
      result["speakerOn"] = try routeSpeaker(true)?.rawValue ?? "none"
      result["speakerOff"] = try routeSpeaker(false)?.rawValue ?? "none"
    } catch {
      result["error"] = String(describing: error)
    }
    result["proximityOn"] = await setProximityMonitoring(true)
    result["proximityOff"] = await setProximityMonitoring(false)
    try? session.setActive(false, options: .notifyOthersOnDeactivation)
    return result
  }
}

private func resampled(_ samples: [Float]) throws -> [Float] {
  guard
    let buffer = AVAudioPCMBuffer(pcmFormat: Speaker.format, frameCapacity: AVAudioFrameCount(samples.count)),
    let channel = buffer.floatChannelData?[0],
    let converter = MicConverter(from: Speaker.format)
  else { throw VoiceModeError.make("bad_audio", "Paradee returned no audio.") }
  buffer.frameLength = AVAudioFrameCount(samples.count)
  samples.withUnsafeBufferPointer { channel.update(from: $0.baseAddress!, count: samples.count) }
  guard let converted = converter.convert(buffer, silence: false) else {
    throw VoiceModeError.make("bad_audio", "Paradee's audio didn't convert to 16 kHz.")
  }
  return converted
}

/// The app's memory as iOS counts it against its limit.
private func footprintMB() -> Int {
  var info = task_vm_info_data_t()
  var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
  let result = withUnsafeMutablePointer(to: &info) {
    $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
      task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
    }
  }
  return result == KERN_SUCCESS ? Int(info.phys_footprint / 1_048_576) : -1
}

func selfTestJSON(_ report: [String: Any]) throws -> String {
  let data = try JSONSerialization.data(withJSONObject: report, options: [.sortedKeys])
  return String(decoding: data, as: UTF8.self)
}
