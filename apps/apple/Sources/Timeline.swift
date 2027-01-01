import AVFoundation
import JavaScriptCore

struct RehearsalError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

struct Meter: Codable, Equatable {
    var bpm = 100
    var denominator = 4
    var accents = [2, 1, 1, 1]
    var division = 1
    var countIn = 0
    var beats: Int {
        get { accents.count }
        set {
            if newValue > beats { accents += Array(repeating: 1, count: newValue - beats) }
            else { accents = Array(accents.prefix(max(1, newValue))) }
        }
    }
    var signature: String { "\(beats)/\(denominator)" }
    var isValid: Bool {
        (20...300).contains(bpm) && [2,4,8,16].contains(denominator) &&
        (1...16).contains(beats) && accents.allSatisfy { (0...2).contains($0) } &&
        (1...4).contains(division) && (0...2).contains(countIn)
    }
}

struct TapTempo {
    private var taps: [Double] = []
    private(set) var count = 0
    var lastTap: Double? { taps.last }

    mutating func tap(_ now: Double) -> Int? {
        if let last = taps.last {
            if now - last < 0.15 { return nil }
            if now - last > 3.1 { self = TapTempo() }
        }
        count += 1
        taps.append(now)
        if taps.count > 7 { taps.removeFirst() }
        guard taps.count > 1, let first = taps.first else { return nil }
        let bpm = 60 * Double(taps.count - 1) / (now - first)
        return min(300, max(20, Int(bpm.rounded())))
    }
}

struct PracticeRange: Codable, Equatable {
    var startMeasure = 1
    var endMeasure = 1
    var times = 2
}

struct SectionDraft: Codable, Equatable, Identifiable {
    var id = UUID()
    var label = ""
    var measures = 8
    var meter = Meter()
    var target: Int?
    var hold = false
    var breath = false

    func dictionary(start: Int) -> [String: Any] {
        var result: [String: Any] = [
            "id": id.uuidString, "label": label, "startMeasure": start,
            "endMeasure": start + measures - 1, "bpm": meter.bpm,
            "timeSignature": ["num": meter.beats, "denom": meter.denominator],
            "beatUnit": [2: "half", 4: "quarter", 8: "eighth", 16: "sixteenth"][meter.denominator] ?? "quarter",
            "accentPattern": meter.accents, "subdivision": meter.division
        ]
        if let target, target != meter.bpm {
            result["tempoChange"] = ["type": target > meter.bpm ? "accel" : "rit", "targetBpm": target]
        }
        if hold { result["fermata"] = ["extraBeats": 1] }
        if breath { result["breath"] = ["durationSec": 1.0, "countIn": true] }
        return result
    }
}

struct Piece: Codable, Identifiable, Equatable {
    var id = UUID()
    var title: String
    var revision = 1
    var sections = [SectionDraft()]
    var countMeasures = 1
    var imported: String?
    var total: Int { sections.reduce(0) { $0 + $1.measures } }

    func json() throws -> String {
        if let imported { return imported }
        var start = 1
        let bars = sections.map { section in
            defer { start += section.measures }
            return section.dictionary(start: start)
        }
        let object: [String: Any] = [
            "id": id.uuidString, "repertoireItemId": id.uuidString,
            "revision": revision, "totalMeasures": total, "sections": bars,
            "countIn": ["measures": countMeasures, "useSectionMeter": true], "jumps": []
        ]
        return String(decoding: try JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys]), as: UTF8.self)
    }
}

struct Pulse: Equatable {
    let time: Double
    let measure: Int
    let index: Int
    let count: Int
    let signature: String
    let kind: Int
    let bpm: Double
    let pass: Int

    var sound: String? {
        switch kind {
        case 1: return "beat"
        case 2: return "downbeat"
        case 3: return "sub"
        case 4: return "countIn"
        default: return nil
        }
    }
}

struct PlayPlan {
    let pulses: [Pulse]
    let duration: Double
    let total: Int
    let cycle: Double?
    var repeats: Bool { cycle != nil }

    static func continuous(_ meter: Meter) -> PlayPlan {
        let seconds = 60 / Double(meter.bpm)
        var events: [Pulse] = []
        for bar in 0...meter.countIn {
            let intro = bar < meter.countIn
            for index in 0..<meter.beats {
                for sub in 0..<(intro ? 1 : meter.division) {
                    let position = Double(bar * meter.beats + index) + Double(sub) / Double(meter.division)
                    let kind = intro ? 4 : sub == 0 ? meter.accents[index] : 3
                    events.append(Pulse(time: position * seconds, measure: 1, index: index,
                                        count: meter.beats, signature: meter.signature, kind: kind, bpm: Double(meter.bpm), pass: 1))
                }
            }
        }
        let cycle = Double(meter.beats) * seconds
        return PlayPlan(pulses: events, duration: cycle * Double(meter.countIn + 1), total: 1, cycle: cycle)
    }

    func location(_ elapsed: Double) -> (pulse: Pulse, bar: Int, fraction: Double) {
        var time = max(0, elapsed)
        var turns = 0
        if let cycle, time >= duration {
            turns = Int((time - duration) / cycle) + 1
            time -= Double(turns) * cycle
        }
        var low = 0, high = pulses.count
        while low < high {
            let mid = (low + high) / 2
            if pulses[mid].time <= time + 0.000_000_1 { low = mid + 1 } else { high = mid }
        }
        var i = max(0, low - 1)
        while i > 0 && pulses[i].kind == 3 { i -= 1 }
        var next = i + 1
        while next < pulses.count && pulses[next].kind == 3 { next += 1 }
        let event = pulses[i]
        let end = next < pulses.count ? pulses[next].time : duration
        let progress = max(0, min(1, (time - event.time) / max(0.001, end - event.time)))
        return (event, event.measure + turns, progress)
    }
}

enum ScoreClock {
    struct Output: Decodable {
        let events: [[Double]]
        let duration: Double
        let total: Int
    }

    static func compile(_ json: String, start: Int = 1, loop: PracticeRange? = nil,
                        countIn: Bool = true, speed: Double = 1, bundle: Bundle = .main) throws -> PlayPlan {
        guard json.utf8.count <= 2_000_000, (0.25...2).contains(speed) else {
            throw RehearsalError("템포맵은 2MB 이내, 연습 속도는 25~200%여야 합니다.")
        }
        guard let url = bundle.url(forResource: "ScoreClock", withExtension: "js"),
              let context = JSContext() else { throw RehearsalError("템포 계산기를 열 수 없습니다.") }
        context.evaluateScript(try String(contentsOf: url, encoding: .utf8))
        let practice = String(decoding: try JSONEncoder().encode(loop), as: UTF8.self)
        let result = context.objectForKeyedSubscript("ScoreClock")?
            .invokeMethod("compile", withArguments: [json, start, practice, countIn])
        if let failure = context.exception {
            let reason = String((failure.toString() ?? "").prefix(320))
            throw RehearsalError("템포맵을 확인하세요. \(reason)")
        }
        guard let text = result?.toString() else { throw RehearsalError("템포맵을 읽지 못했습니다.") }
        let output = try JSONDecoder().decode(Output.self, from: Data(text.utf8))
        guard !output.events.isEmpty, output.total > 0, output.duration > 0,
              output.duration / speed <= 604800 else { throw RehearsalError("연주 길이를 확인하세요.") }
        var events: [Pulse] = []
        events.reserveCapacity(output.events.count)
        for row in output.events {
            guard row.count == 9, row.allSatisfy({ $0.isFinite && abs($0) < 1e9 }),
                  row[7] > 0, row[8] > 0,
                  row[0] >= 0, row[0] < output.duration, row[3] > 0, row[5] > 0,
                  row[0] / speed >= (events.last?.time ?? -1) + 0.012 else {
                throw RehearsalError("클릭 간격이 너무 짧거나 잘못된 박자입니다. 연습 속도를 낮춰 보세요.")
            }
            events.append(Pulse(time: row[0] / speed, measure: Int(row[1]), index: Int(row[2]),
                                count: Int(row[3]), signature: "\(Int(row[7]))/\(Int(row[8]))",
                                kind: Int(row[4]), bpm: row[5] * speed, pass: Int(row[6])))
        }
        return PlayPlan(pulses: events, duration: output.duration / speed, total: output.total, cycle: nil)
    }
}
