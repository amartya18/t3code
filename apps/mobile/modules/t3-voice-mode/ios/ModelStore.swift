import CryptoKit
@_implementationOnly import FluidAudio
import Foundation

/// Every model lives under one directory we own, so status, size and delete agree with FluidAudio's loaders.
enum ModelStore {
  static let base: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("T3VoiceMode", isDirectory: true)
  static let root = base.appendingPathComponent("Models", isDirectory: true)
  static let asr = root.appendingPathComponent(Repo.parakeetV3.folderName, isDirectory: true)
  static let ctc = root.appendingPathComponent(Repo.parakeetCtc110m.folderName, isDirectory: true)
  static let vadModel = root.appendingPathComponent(Repo.vad.folderName, isDirectory: true)
    .appendingPathComponent(sileroFrameModel)
  static let turnModel = root.appendingPathComponent("smart-turn-v3.2", isDirectory: true)
    .appendingPathComponent("smart_turn.mlmodelc", isDirectory: true)

  /// FluidAudio's VadManager loads only the 256 ms model, which ORs eight frames together.
  private static let sileroFrameModel = "silero-vad-unified-v6.0.0.mlmodelc"
  private static let retiredFolders = ["parakeet-eou-streaming", "kokoro-82m-coreml"]

  private struct Pinned {
    let remote: String
    let folder: URL
    let files: [(path: String, sha256: String)]
  }

  private static let paradeeRepo =
    "https://huggingface.co/FluidInference/paradee-8m-coreml/resolve/a1e13250e9ef86f8dbd0c411d8e4c7b49e452651/v1.3/"
  /// Paradee's English frontend reads these from FluidAudio's `kokoro` folder.
  private static let kokoroRepo =
    "https://huggingface.co/FluidInference/kokoro-82m-coreml/resolve/51c072023b254cd02368102ab88bcfbff6cad4cd/"

  private static let turn = Pinned(
    remote: "https://huggingface.co/aufklarer/Smart-Turn-v3.2-CoreML/resolve/75f069717f500947195fa1945c46ddb472559cff/smart_turn.mlmodelc/",
    folder: turnModel,
    files: [
      ("coremldata.bin", "9245ac99889c9d738cba6c89da9e851fd16488bf8effbc15a109d06b401c9383"),
      ("analytics/coremldata.bin", "1646746d0029e78d26be065e62602d4f89e51013ec238b653adf7d7d21057f89"),
      ("model.mil", "41a6d9ac0f7d01d738e56ecdf4435e55f139591541b7cf1a4dba6b9ce2f1c9ef"),
      ("weights/weight.bin", "b6295316741a0149e1fcab7cdf030e1b9bfb0eef778207accee91a2a9703a39c"),
    ])

  private static let paradee = Pinned(
    remote: paradeeRepo + "int8/",
    folder: root.appendingPathComponent(Repo.paradeeV13Int8.folderName, isDirectory: true),
    files: [
      ("ParadeeText.mlmodelc/coremldata.bin", "db50ffbc4802e6739e0c0d9677f9a6220df03e32de04285cabfc79dce015c908"),
      ("ParadeeText.mlmodelc/analytics/coremldata.bin", "b975ca217816070bb585738391dda57f3e001601ad75d85689b72f874ef4eb7c"),
      ("ParadeeText.mlmodelc/metadata.json", "dd108d5139c862afa9c7ebd3cb31af34d787f2e9c38d6c70ca80862f925a7d43"),
      ("ParadeeText.mlmodelc/model.mil", "5fae742c33329b76096803e8fb329a4b490c4c16d2fb95b9233b284b887dc0fe"),
      ("ParadeeText.mlmodelc/weights/weight.bin", "d8133156494167847d4a556498238387f65e0bf706aa183fde4512341631947c"),
      ("ParadeeAcoustic.mlmodelc/coremldata.bin", "2d49be0db5ec5116e93ec75c41345094129e21cf1553250f1e3d9e4974793b37"),
      ("ParadeeAcoustic.mlmodelc/analytics/coremldata.bin", "6791d4a84006af87dcba8d85c8ac2f7667662128e2832beee387d337bfd8aca2"),
      ("ParadeeAcoustic.mlmodelc/metadata.json", "fb1f9c81e8aa81e08aec394e04b57658f63fd842345db4b0d9adb1111d5d9c42"),
      ("ParadeeAcoustic.mlmodelc/model.mil", "5a164b41893f7cd375e7eba2905d2e23cff2917924439bce8eb5686945540d3a"),
      ("ParadeeAcoustic.mlmodelc/weights/weight.bin", "54dea375df904f7ef2225797b3f6601ad80c7b1e2b836dd56ab7eeac912f561c"),
      ("vocab.json", "3534d2a750475ae3df95830c11c00ffb4697622bf30622442aad0d603a456b68"),
    ])

  private static let paradeeG2P = Pinned(
    remote: paradeeRepo + "g2p/",
    folder: root.appendingPathComponent(Repo.paradeeV13G2P.folderName, isDirectory: true),
    files: [
      ("ParadeeG2P.mlmodelc/coremldata.bin", "3ddf1fb5231131d05ced2dc0c7f3e3e6ef830dd31834784ff93d2707ca5dc470"),
      ("ParadeeG2P.mlmodelc/analytics/coremldata.bin", "81b442907f4f6c229168d83d971877f7f3cc7ca843c17ed422db11b31c05c7b7"),
      ("ParadeeG2P.mlmodelc/metadata.json", "997f0089dc1db50047c62907553320b4492940f186c4b317836e6f2a6e1ce66e"),
      ("ParadeeG2P.mlmodelc/model.mil", "0ba2789354a893fcb9c58b811e2555f1daffb428b310c6be764bc4b51a53cc51"),
      ("ParadeeG2P.mlmodelc/weights/weight.bin", "c00f4cd57d44e63102186b115b9f05da146855d7b6ce08391d386f285b6226a8"),
      ("paradee_g2p.json", "86694d99fb88dbd915d9ffd28b34f3d1d1945f50ee54f4ba87ef9b41d7a2a18b"),
    ])

  /// The BART G2P (words with digits) and misaki's American lexicon.
  private static let english = Pinned(
    remote: kokoroRepo,
    folder: root.appendingPathComponent(Repo.kokoro.folderName, isDirectory: true),
    files: [
      ("G2PEncoder.mlmodelc/coremldata.bin", "0f14d46ca9fd06c68b4717294575b2b99449e67d40b7a2c56f926bf05cd90b11"),
      ("G2PEncoder.mlmodelc/analytics/coremldata.bin", "cf7fbd7e7a65529b2d2bf3941e458a0ab6dff7a298bf48e205a1727c81c26a99"),
      ("G2PEncoder.mlmodelc/metadata.json", "c8e0cfd7f494ac1b3662ff8f1914b2b45f79ffb2791724cdc0576981996732e1"),
      ("G2PEncoder.mlmodelc/model.mil", "8c617e569f37286b056dad800d862dc145be9a95fa9ed43857bb646ba199d7da"),
      ("G2PEncoder.mlmodelc/weights/weight.bin", "6926bcd2827d21fec82839487b987e06f85fd8a6a5bb896bc4f6062461d014ec"),
      ("G2PDecoder.mlmodelc/coremldata.bin", "607e960f19b4d9a30317a5a11869fcce84b300a909fcab2cc756c0d98e2dacd9"),
      ("G2PDecoder.mlmodelc/analytics/coremldata.bin", "dbf1767747fdc188222d467a45b04608b396c76c71db3abb18a5fb3680ef9827"),
      ("G2PDecoder.mlmodelc/metadata.json", "e54e98484fd60d26f22fd3c4e7fe87b0d92a5d2de1f958cc3c4bb36d4ae06a44"),
      ("G2PDecoder.mlmodelc/model.mil", "fe647c598e0d9454d360b8ee49a59ae57ca147fc5330863ba84ccb90dce482ad"),
      ("G2PDecoder.mlmodelc/weights/weight.bin", "cbaeb4e743359f607ab161af0c6d8a817462fdaec622ee788ef8ef952c5f8214"),
      ("g2p_vocab.json", "295ed64b86c2820cd665b0602ae50c6947c0e82ac643082873e0be87dca282ce"),
      ("us_lexicon_cache.json", "6b36ba313202227d6914ad32cd684a0304bd2757e9ec4158ea7bc36ec40e224e"),
    ])

  /// misaki's British lexicon, for the `bf_` and `bm_` voices only.
  private static let british = Pinned(
    remote: kokoroRepo, folder: english.folder,
    files: [("gb_lexicon_cache.json", "022bd262f04a7848fcba4b191e9bb9af366cb30ac3af5d565e8260dab2330cb6")])

  private static func tts(_ config: VoiceConfig) -> [Pinned] {
    Speaker.paradeeVoice(config.voiceId).isBritish ? [paradee, paradeeG2P, english, british] : [paradee, paradeeG2P, english]
  }

  static func requiredFiles(_ config: VoiceConfig) -> [URL] {
    let sets: [(Repo, Set<String>)] = [
      (.parakeetV3, ModelNames.ASR.requiredModelsV3().union([ModelNames.ASR.vocabularyFile])),
      (.parakeetCtc110m, ModelNames.CTC.requiredFiles.union(["tokenizer.json"])),
    ]
    let fluid = sets.flatMap { repo, names in
      names.map { root.appendingPathComponent(repo.folderName).appendingPathComponent($0) }
    }
    let pinned = ([turn] + tts(config)).flatMap { set in set.files.map { set.folder.appendingPathComponent($0.path) } }
    return [vadModel] + fluid + pinned
  }

  static func status(_ config: VoiceConfig) -> [String: Any] {
    let files = requiredFiles(config)
    let present = files.filter { FileManager.default.fileExists(atPath: $0.path) }.count
    let state = present == files.count ? "ready" : present == 0 ? "missing" : "partial"
    return ["state": state, "bytesOnDisk": bytesOnDisk()]
  }

  static func isReady(_ config: VoiceConfig) -> Bool {
    requiredFiles(config).allSatisfy { FileManager.default.fileExists(atPath: $0.path) }
  }

  static func bytesOnDisk() -> Int {
    guard let files = FileManager.default.enumerator(at: base, includingPropertiesForKeys: [.totalFileAllocatedSizeKey])
    else { return 0 }
    var total = 0
    for case let url as URL in files {
      total += (try? url.resourceValues(forKeys: [.totalFileAllocatedSizeKey]).totalFileAllocatedSize) ?? 0
    }
    return total
  }

  static func download(_ config: VoiceConfig, progress: @escaping @Sendable (String, Double) -> Void) async throws {
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    var excluded = URLResourceValues()
    excluded.isExcludedFromBackup = true
    var baseURL = base
    try baseURL.setResourceValues(excluded)
    for folder in retiredFolders { try? FileManager.default.removeItem(at: root.appendingPathComponent(folder)) }

    try await ModelHub.download(.vad, to: root, additionalModelNames: [sileroFrameModel]) {
      progress("vad", $0.fractionCompleted)
    }
    try await AsrModels.download(to: asr, version: .v3) { progress("asr", 0.8 * $0.fractionCompleted) }
    try await CtcModels.download(to: ctc, variant: .ctc110m) { progress("asr", 0.8 + 0.2 * $0.fractionCompleted) }
    try await fetch([turn]) { progress("turn", $0) }
    try await fetch(tts(config)) { progress("tts", $0) }
  }

  /// Files from pinned Hugging Face commits; each lands at its path only after its SHA-256 matches.
  private static func fetch(_ sets: [Pinned], progress: @escaping @Sendable (Double) -> Void) async throws {
    let files: [(url: URL, to: URL, sha256: String)] = sets.flatMap { set in
      set.files.map { (url: URL(string: set.remote + $0.path)!, to: set.folder.appendingPathComponent($0.path), sha256: $0.sha256) }
    }
    for (index, file) in files.enumerated() {
      progress(Double(index) / Double(files.count))
      guard !FileManager.default.fileExists(atPath: file.to.path) else { continue }
      let (temporary, response) = try await URLSession.shared.download(from: file.url)
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      let data = try Data(contentsOf: temporary, options: .mappedIfSafe)
      let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
      guard status == 200, digest == file.sha256 else {
        try? FileManager.default.removeItem(at: temporary)
        throw VoiceModeError.make(
          "download_failed", "\(file.url.lastPathComponent) failed its check (HTTP \(status)).")
      }
      try FileManager.default.createDirectory(at: file.to.deletingLastPathComponent(), withIntermediateDirectories: true)
      try FileManager.default.moveItem(at: temporary, to: file.to)
    }
    progress(1)
  }

  static func delete() throws {
    guard FileManager.default.fileExists(atPath: base.path) else { return }
    try FileManager.default.removeItem(at: base)
  }
}
