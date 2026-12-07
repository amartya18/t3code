import ExpoModulesCore

public final class T3VoiceModeModule: Module {
  private let engine = VoiceEngine()

  public func definition() -> ModuleDefinition {
    Name("T3VoiceMode")
    Events("vad", "micLevel", "playback", "models", "route", "speaker", "interruption", "error")

    OnCreate {
      self.engine.events.attach(self)
    }

    OnDestroy {
      let engine = self.engine
      Task { await engine.stop() }
    }

    AsyncFunction("configure") { (record: VoiceEngineConfigRecord) async throws in
      let config = try VoiceConfig(record)
      await self.engine.configure(config)
    }

    AsyncFunction("modelStatus") { () async throws -> [String: Any] in
      try await self.engine.modelStatus()
    }

    AsyncFunction("downloadModels") { () async throws in
      try await self.engine.downloadModels()
    }

    AsyncFunction("deleteModels") { () async throws in
      try await self.engine.deleteModels()
    }

    AsyncFunction("prepare") { () async throws in
      try await self.engine.prepare()
    }

    AsyncFunction("start") { () async throws in
      try await self.engine.start()
    }

    AsyncFunction("stop") { () async in
      await self.engine.stop()
    }

    Function("setMuted") { (muted: Bool) in
      self.engine.setMuted(muted)
    }

    AsyncFunction("setVocabulary") { (terms: [VocabularyTermRecord]) async throws in
      try await self.engine.setVocabulary(terms.map(VocabularyTerm.init))
    }

    AsyncFunction("transcribe") { (fromMs: Double, toMs: Double) async throws -> [String: Any] in
      ["text": try await self.engine.transcribe(fromMs: fromMs, toMs: toMs)]
    }

    AsyncFunction("turnScore") { (fromMs: Double, toMs: Double) async throws -> [String: Any] in
      ["probability": Double(try await self.engine.turnScore(fromMs: fromMs, toMs: toMs))]
    }

    AsyncFunction("speak") { (id: String, text: String, seq: Int) async throws in
      try await self.engine.speak(id: id, text: text, seq: seq)
    }

    Function("setSpeaker") { (on: Bool) in
      self.engine.setSpeaker(on)
    }

    AsyncFunction("playChime") { (uri: String) async throws in
      try await self.engine.playChime(URL(string: uri) ?? URL(fileURLWithPath: uri))
    }

    Function("duck") { (level: Double) in
      self.engine.duck(level)
    }

    Function("stopSpeech") { (fadeMs: Double, seq: Int) in
      self.engine.stopSpeech(fadeMs: fadeMs, seq: seq)
    }

    AsyncFunction("startRecording") { (uri: String) throws -> Double in
      let url = URL(string: uri).flatMap { $0.isFileURL ? $0 : nil } ?? URL(fileURLWithPath: uri)
      return try self.engine.recorder.start(url)
    }
  }
}
