import Foundation

/// One thread for Paradee's actor, draining an autorelease pool after every job. Core ML autoreleases
/// its prediction outputs, and Swift's cooperative threads don't drain a pool per job.
final class ParadeeExecutor: TaskExecutor, @unchecked Sendable {
  static let shared = ParadeeExecutor()
  static let threadName = "T3VoiceMode.Paradee"

  private let condition = NSCondition()
  private var jobs: [UnownedJob] = []

  private init() {
    let thread = Thread { [unowned self] in run() }
    thread.name = Self.threadName
    thread.stackSize = 16 << 20
    thread.qualityOfService = .userInitiated
    thread.start()
  }

  func enqueue(_ job: consuming ExecutorJob) {
    let job = UnownedJob(job)
    condition.lock()
    jobs.append(job)
    condition.signal()
    condition.unlock()
  }

  private func run() {
    while true {
      condition.lock()
      while jobs.isEmpty { condition.wait() }
      let job = jobs.removeFirst()
      condition.unlock()
      autoreleasepool { job.runSynchronously(on: asUnownedTaskExecutor()) }
    }
  }
}
