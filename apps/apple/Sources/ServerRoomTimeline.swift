import Foundation

struct RoomAnchor: Decodable, Hashable {
    let measure: Int
    let pass: Int
}

// The shared score compiler expands all repeats, tempo expressions, pickups and breaths.
// Keep indices of the first written beat of each visit, including muted first beats.
struct RoomTimeline {
    private let score: PlayPlan
    private let countMeasures: Int
    private let indices: [RoomAnchor: Int]
    private let visits: [Int: Int]
    var total: Int { score.total }
    func passes(_ measure: Int) -> Int { visits[measure] ?? 0 }

    init(response: Data, room: RoomInfo) throws {
        struct Revision: Decodable {
            struct Map: Decodable {
                struct Count: Decodable { let measures: Int }
                let repertoireItemId: String
                let revision: Int
                let countIn: Count
            }
            let repertoireId: String
            let revision: Int
            let data: Map
        }
        let pinned = try JSONDecoder().decode(Revision.self, from: response)
        guard pinned.repertoireId == room.repertoireId, pinned.revision == room.tempoMapRevision,
              pinned.data.repertoireItemId == room.repertoireId, pinned.data.revision == room.tempoMapRevision,
              let object = try JSONSerialization.jsonObject(with: response) as? [String: Any],
              let data = object["data"] as? [String: Any] else {
            throw RehearsalError("합주방에 고정된 곡 또는 템포맵 버전과 일치하지 않습니다.")
        }
        let raw = String(decoding: try JSONSerialization.data(withJSONObject: data), as: UTF8.self)
        score = try ScoreClock.compile(raw, countIn: false)
        countMeasures = pinned.data.countIn.measures
        var positions: [RoomAnchor: Int] = [:], passes: [Int: Int] = [:]
        for (index, beat) in score.pulses.enumerated() where beat.kind != 4 {
            let key = RoomAnchor(measure: beat.measure, pass: beat.pass)
            if positions[key] == nil {
                positions[key] = index
                passes[beat.measure] = beat.pass
            }
        }
        indices = positions
        visits = passes
    }

    private func start(_ anchor: RoomAnchor, countIn: Bool) throws -> (index: Int, intro: Int, origin: Double) {
        guard let index = indices[anchor] else { throw RehearsalError("곡에 있는 마디와 반복 차수를 선택하세요.") }
        let beat = score.pulses[index]
        // buildCountIn uses the full meter even at a pickup, and the tempo at that visit's first beat.
        let count = countIn ? beat.count * countMeasures : 0
        return (index, count, beat.time - Double(count) * (60 / beat.bpm))
    }

    func durationMs(_ anchor: RoomAnchor, countIn: Bool) throws -> Int {
        let origin = try start(anchor, countIn: countIn).origin
        return Int(ceil((score.duration - origin) * 1000))
    }

    struct Schedule {
        let plan: PlayPlan
        let hostTime: Double
    }

    // serverStartTimeNs is the first count-in click (or first written beat without an intro).
    // If that window passed, join only at a subsequent written boundary on the original clock.
    func schedule(_ anchor: RoomAnchor, countIn: Bool, startTime: Double, earliest: Double) throws -> Schedule? {
        let start = try start(anchor, countIn: countIn)
        var offset = start.index
        var origin = start.origin
        var pulses: [Pulse] = []
        let first = score.pulses[offset]
        if startTime < earliest {
            guard let next = score.pulses.indices[offset...].first(where: { index in
                let beat = score.pulses[index]
                return startTime + (beat.time - origin) >= earliest && beat.kind != 4 &&
                    indices[RoomAnchor(measure: beat.measure, pass: beat.pass)] == index
            }) else { return nil }
            offset = next
            origin = score.pulses[next].time
        } else {
            for n in 0..<start.intro {
                pulses.append(Pulse(time: Double(n) * (60 / first.bpm), measure: first.measure, index: n % first.count,
                                    count: first.count, signature: first.signature, kind: 4, bpm: first.bpm, pass: first.pass))
            }
        }
        if origin == 0 && offset == 0 && pulses.isEmpty {
            return Schedule(plan: score, hostTime: startTime - start.origin)
        }
        pulses.reserveCapacity(pulses.count + score.pulses.count - offset)
        for beat in score.pulses[offset...] {
            pulses.append(Pulse(time: beat.time - origin, measure: beat.measure, index: beat.index,
                                count: beat.count, signature: beat.signature, kind: beat.kind, bpm: beat.bpm, pass: beat.pass))
        }
        let plan = PlayPlan(pulses: pulses, duration: score.duration - origin, total: total, cycle: nil)
        return Schedule(plan: plan, hostTime: startTime + (origin - start.origin))
    }
}

// Wire timestamps are integer epoch nanoseconds. The local clock is the same monotonic
// AVAudioTime host clock used by ClickOutput. All intervals below are in seconds.
struct RoomClock {
    static let burstSize = 10
    private var burst: [(rtt: Double, offset: Double)] = []
    private var recent: [Double] = []
    private(set) var offset: Double?
    private(set) var roundTrip: Double?
    private(set) var deferred = false

    mutating func observe(sent: Double, receivedNs: Int64, repliedNs: Int64?, now: Double, retry: Bool = false) -> Bool {
        let reply = repliedNs ?? receivedNs
        guard receivedNs > 0, reply >= receivedNs else { return false }
        let rtt = now - sent - Double(reply - receivedNs) / 1e9
        guard rtt >= 0, now - sent <= 120, rtt.isFinite else { return false }
        let estimate = Double(receivedNs) / 1e9 - (sent + rtt / 2)
        if let offset {
            roundTrip = rtt
            if retry, let last = recent.last {
                recent[recent.count - 1] = min(last, rtt)
            } else {
                recent.append(rtt)
                if recent.count > 8 { recent.removeFirst() }
            }
            let best = recent.min() ?? rtt
            deferred = rtt > max(best * 2.5, best + 0.010)
            if !deferred { self.offset = offset + 0.2 * (estimate - offset) }
        } else {
            burst.append((rtt, estimate))
            if burst.count == Self.burstSize, let best = burst.min(by: { $0.rtt < $1.rtt }) {
                recent = [best.rtt]
                offset = best.offset
                roundTrip = best.rtt
                burst = []
            }
        }
        return true
    }
}
