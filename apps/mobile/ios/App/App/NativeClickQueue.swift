import Foundation

/// Timings are in host-clock seconds. A slot owns a single buffer until the
/// longest click has finished, so replacing a future beat preserves audible tails.
struct NativeClickQueue {
    struct Click {
        let atTimeSec: Double
        let kind: String
    }

    static let voiceCount = 8
    static let maxDuration = 0.060
    private var clicks: [Click] = []
    private var cursor = 0
    private var scheduled = Array<Double?>(repeating: nil, count: voiceCount)
    private(set) var endTimeSec: Double?

    mutating func schedule(_ incoming: [Click], endTimeSec: Double?) {
        let sorted = incoming.sorted { $0.atTimeSec < $1.atTimeSec }
        if let first = sorted.first, let last = clicks.last, last.atTimeSec > first.atTimeSec {
            clicks = (Array(clicks.dropFirst(cursor)) + sorted).sorted { $0.atTimeSec < $1.atTimeSec }
            cursor = 0
        } else {
            clicks.append(contentsOf: sorted)
        }
        // Calibration sends isolated clicks. Timeline playback always supplies its true end.
        self.endTimeSec = endTimeSec ?? clicks.last.map { $0.atTimeSec + 0.2 }
    }

    mutating func cancel(from cutoff: Double, now: Double) -> [Int] {
        let start = cutoff - 0.000_001
        if let index = clicks.firstIndex(where: { $0.atTimeSec >= start }) {
            clicks.removeSubrange(index...)
            cursor = min(index, cursor)
        }
        endTimeSec = nil
        var remove: [Int] = []
        for index in scheduled.indices {
            if let time = scheduled[index], time > now, time >= start {
                scheduled[index] = nil
                remove.append(index)
            }
        }
        return remove
    }

    mutating func next(now: Double) -> (voice: Int, click: Click)? {
        while cursor < clicks.count, clicks[cursor].atTimeSec < now - 0.02 { cursor += 1 }
        guard cursor < clicks.count, clicks[cursor].atTimeSec <= now + 0.75,
              let voice = scheduled.firstIndex(where: { time in
                  guard let time else { return true }
                  return time + Self.maxDuration <= now
              }) else { return nil }
        let click = clicks[cursor]
        cursor += 1
        scheduled[voice] = click.atTimeSec
        return (voice, click)
    }

    mutating func resume(now: Double) {
        scheduled = Array(repeating: nil, count: Self.voiceCount)
        cursor = clicks.firstIndex(where: { $0.atTimeSec > now }) ?? clicks.count
    }
}
