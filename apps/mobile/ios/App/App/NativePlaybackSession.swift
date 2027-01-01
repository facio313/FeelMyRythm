import Foundation

/// Owned exclusively by the audio controller's serial queue. A fresh WebView can
/// reuse the same JavaScript playback ID, so callbacks capture a unique run.
final class NativePlaybackSession {
    final class Run: Sendable {
        let id: Int

        init(id: Int) { self.id = id }
    }

    enum Interruption: Equatable {
        case ignore, pause, resumed, finish(String)
    }

    private var owner: UUID?
    private(set) var current: Run?
    private(set) var interrupted = false

    func attach(_ bridge: UUID) {
        owner = bridge
    }

    func accepts(_ bridge: UUID) -> Bool {
        owner == bridge
    }

    func begin(_ id: Int, from bridge: UUID) -> Run? {
        guard accepts(bridge), current == nil else { return nil }
        let run = Run(id: id)
        current = run
        return run
    }

    func finish() -> Int? {
        let id = current?.id
        current = nil
        interrupted = false
        return id
    }

    func interruption(
        _ run: Run,
        began: Bool,
        canResume: Bool,
        now: Double,
        endTimeSec: Double?,
        resume: () throws -> Void
    ) -> Interruption {
        guard current === run else { return .ignore }
        if began {
            guard !interrupted else { return .ignore }
            interrupted = true
            return .pause
        }
        guard interrupted else { return .ignore }
        if let endTimeSec, now >= endTimeSec { return .finish("naturalEnd") }
        guard canResume else { return .finish("audioFocusLoss") }
        do {
            try resume()
            interrupted = false
            return .resumed
        } catch {
            return .finish("resumeFailed")
        }
    }
}
