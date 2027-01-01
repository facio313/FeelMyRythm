import AppKit
import AVFoundation
import PDFKit
import SwiftUI

@main @MainActor
enum AppleChecks {
    static var passed = 0
    static func check(_ value: Bool, _ label: String) throws {
        guard value else { throw RehearsalError("FAIL \(label)") }
        passed += 1
    }

    static func rejects(_ label: String, _ body: () throws -> Void) throws {
        do { try body() } catch { passed += 1; return }
        throw RehearsalError("FAIL accepted \(label)")
    }

    static func main() async {
        do {
            let root = URL(fileURLWithPath: CommandLine.arguments[1]).appendingPathComponent("TestShelf")
            try testMeter()
            try testServerRoom()
            try testSharedMaterials()
            try testConnection()
            try testMap()
            try testPitchAndEnsemble()
            try testShelf(root)
            try testPages(root)
            try await testStudio(root)
            print("Apple checks passed · \(passed)")
        } catch {
            FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
            exit(1)
        }
    }

    static func testMeter() throws {
        var meter = Meter(bpm: 120, denominator: 8, accents: [2,0,1], division: 2, countIn: 1)
        let plan = PlayPlan.continuous(meter)
        try check(plan.cycle == 1.5 && plan.duration == 3, "3/8 timing")
        try check(plan.pulses.compactMap(\.sound) == ["countIn","countIn","countIn","downbeat","sub","sub","beat","sub"], "muted primary")
        try check(plan.location(1.74).pulse.kind == 2, "first beat")
        try check(plan.location(1.76).pulse.kind == 2, "subdivision keeps primary")
        try check(plan.location(3).bar == 2 && plan.location(3).pulse.index == 0, "cycle skips count-in")
        try check(plan.location(3601.5).bar == 2401, "one hour, no phase accumulation")
        let run = Playing(id: UUID(), plan: plan, anchor: 100, title: "quick")
        let later = 100.0 + 1.5 + 37 * 1.5 + 0.75
        meter.bpm = 90
        let changed = run.retimed(meter, at: later)
        let position = changed.run.plan.location(later - changed.run.anchor)
        try check(position.bar == 38 && position.pulse.index == 1, "retime keeps bar and beat")
        try check(abs(position.fraction - 0.5) < 1e-6 && changed.offset == 74, "retime keeps phase")
        try check(run.retimed(meter, at: 100.3).run.plan.pulses.first?.kind == 4, "retime keeps intro")
        meter.beats = 1
        meter.beats = 4
        try check(meter.accents == [2,1,1,1], "meter resize")
        var taps = TapTempo()
        try check(taps.tap(1) == nil && taps.tap(1.5) == 120 && taps.tap(2) == 120, "tap average")
        try check(taps.tap(2.02) == nil && taps.tap(7) == nil, "debounce and reset")
    }

    static func testMap() throws {
        let meter = Meter(bpm: 120)
        var song = Piece(title: "Study", sections: [SectionDraft(measures: 4, meter: meter)])
        let json = try song.json()
        let first = try ScoreClock.compile(json)
        try check(first.total == 4 && first.duration == 10 && first.pulses.count == 20, "count-in + written bars")
        try check(first.pulses.first?.kind == 4 && first.pulses[4].time == 2, "count-in boundary")
        let seek = try ScoreClock.compile(json, start: 3, countIn: false, speed: 0.5)
        try check(seek.pulses[0].time == 0 && seek.pulses[0].measure == 3 && seek.duration == 8, "seek + half speed")
        let loop = try ScoreClock.compile(json, loop: PracticeRange(startMeasure: 2, endMeasure: 3, times: 3), countIn: false)
        try check(loop.duration == 12 && loop.pulses.map(\.measure).filter { $0 == 3 }.count == 12, "practice loop")
        try rejects("invalid seek") { _ = try ScoreClock.compile(json, start: 9) }
        try rejects("bad map") { _ = try ScoreClock.compile("{}") }
        try rejects("input as code") { _ = try ScoreClock.compile("null); throw 'x'; (") }
        try rejects("invalid loop") { _ = try ScoreClock.compile(json, loop: PracticeRange(startMeasure: 3, endMeasure: 2)) }
        song.sections[0].hold = true
        song.sections[0].breath = true
        song.sections.append(SectionDraft(measures: 1, meter: Meter(bpm: 60, accents: [2,1,1])))
        let timed = try ScoreClock.compile(song.json(), countIn: false)
        try check(abs(timed.duration - 15.5) < 0.00001, "fermata, breath and new meter")
        try check(timed.pulses.filter { $0.kind == 4 }.count == 3, "reentry")
        song.sections[0].target = 80
        let slower = try ScoreClock.compile(song.json(), countIn: false)
        try check(slower.duration > timed.duration, "ritardando")
        var map = try JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
        map["jumps"] = [["type": "repeat", "startMeasure": 1, "endMeasure": 2, "times": 2]]
        let raw = String(decoding: try JSONSerialization.data(withJSONObject: map), as: UTF8.self)
        let imported = Piece(title: "Import", imported: raw)
        try check(try imported.json() == raw, "import retained")
        let repeated = try ScoreClock.compile(imported.json(), countIn: false)
        try check(repeated.pulses.filter { $0.index == 0 }.map(\.measure) == [1,2,1,2,3,4], "repeat order")
        try check(repeated.pulses[8].pass == 2, "repeat pass")
    }

    static func testPitchAndEnsemble() throws {
        for value in [55.0, 110, 261.626, 440, 880] {
            let samples = (0..<4096).map { Float(0.35 * sin(Double($0) * 2 * Double.pi * value / 48000)) }
            guard let hz = Pitch.detect(samples, rate: 48000) else { throw RehearsalError("No pitch \(value)") }
            try check(abs(1200 * log2(hz / value)) < 5, "tuning \(value)")
        }
        try check(Pitch.detect(.init(repeating: 0, count: 4096), rate: 44100) == nil, "silence")
        try check(Pitch(frequency: 440, reference: 440).name == "A4", "note name")
        try check(Pitch(frequency: 439, reference: 440).cents < 0, "pitch direction")
        var clock = ClockSamples()
        clock.observe(sent: 10, received: 15.2, replied: 15.213, now: 10.253)
        clock.observe(sent: 12, received: 17.01, replied: 17.012, now: 12.022)
        clock.observe(sent: 50, received: 16, replied: 17, now: 49)
        try check(clock.samples.count == 2 && abs((clock.best?.offset ?? 0) - 5) < 0.00001, "clock offset")
        try check(abs((clock.best?.roundTrip ?? 0) - 0.02) < 0.00001, "RTT excludes processing")
        let song = Piece(title: "Test")
        let score = EnsembleScore(revision: UUID(), title: song.title, meter: Meter(), map: try song.json(),
                                  start: 3, loop: nil, countIn: true, speed: 80)
        let packet = try JSONEncoder().encode(BandEvent.score(score))
        guard case .score(let other) = try JSONDecoder().decode(BandEvent.self, from: packet) else {
            throw RehearsalError("protocol")
        }
        try check(try other.plan().pulses == score.plan().pulses && score.revision == other.revision, "identical peers")
        var bad = Meter()
        bad.accents = []
        let invalid = EnsembleScore(revision: UUID(), title: "wrong", meter: bad, map: nil,
                                    start: 1, loop: nil, countIn: true, speed: 100)
        try rejects("peer meter") { _ = try invalid.plan() }
    }

    static func testShelf(_ root: URL) throws {
        let store = LibraryStore(root: root)
        var library = try store.load()
        let song = Piece(title: "Local score")
        let part = Part(pieceID: song.id, name: "Viola", pages: 2)
        library.pieces = [song]
        library.selected = song.id
        library.parts = [part]
        library.notes.append(PracticeNote(pieceID: song.id, title: song.title, text: "Slow", seconds: 42))
        try store.save(library)
        var loaded = try store.load()
        try check(loaded.pieces == [song] && loaded.parts == [part], "library round trip")
        loaded.remove(song.id)
        try check(loaded.notes.count == 1 && loaded.notes[0].pieceID == nil, "keep notes")
        try check(loaded.selected == nil && loaded.parts.count == 1 && loaded.parts[0].pieceID == nil, "keep parts")
        loaded.meter.bpm = 0
        try rejects("invalid write") { try store.save(loaded) }
        try check(try store.load().pieces == [song], "old state intact")
        let broken = LibraryStore(root: root.appendingPathComponent("Invalid"))
        _ = try broken.load()
        try Data("invalid".utf8).write(to: broken.file)
        let studio = Studio(store: broken)
        try check(!studio.save { $0.volume = 0.1 }, "refuse overwrite")
        try check(try Data(contentsOf: broken.file) == Data("invalid".utf8), "damaged file intact")
    }

    static func testPages(_ root: URL) throws {
        let source = root.appendingPathComponent("example.pdf")
        var size = CGRect(x: 0, y: 0, width: 250, height: 400)
        let output = CGContext(source as CFURL, mediaBox: &size, nil)!
        for _ in 0..<3 {
            output.beginPDFPage(nil)
            output.setFillColor(gray: 1, alpha: 1)
            output.fill(size)
            output.setFillColor(gray: 0, alpha: 1)
            output.fill(CGRect(x: 80, y: 100, width: 90, height: 200))
            output.endPDFPage()
        }
        output.closePDF()
        var (part, bytes) = try LibraryStore.prepareScore(source, pieceID: nil)
        try check(part.pages == 3 && !bytes.isEmpty, "read PDF")
        try part.map(9, to: 1)
        try part.map(17, to: 2)
        try check(part.page(for: 15) == 1 && part.page(for: 17) == 2, "follow page")
        try rejects("overlap") { try part.map(17, to: 1) }
        part.marks = [Mark(page: 1, points: [CGPoint(x: 0.15, y: 0.27), CGPoint(x: 0.5, y: 0.7)], color: 0)]
        let copy = try SheetRenderer.annotated(source, part)
        let doc = PDFDocument(data: copy)
        try check(doc?.page(at: 1)?.annotations.count == 1, "annotated PDF")
        try check(PDFDocument(url: source)?.page(at: 1)?.annotations.isEmpty == true, "unchanged original")
        let image = try SheetRenderer.render(source, page: 1)
        guard let data = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: data) else {
            throw RehearsalError("missing page pixels")
        }
        let center = bitmap.colorAt(x: bitmap.pixelsWide / 2, y: bitmap.pixelsHigh / 2)?.usingColorSpace(.deviceGray)
        let margin = bitmap.colorAt(x: bitmap.pixelsWide / 8, y: bitmap.pixelsHigh / 2)?.usingColorSpace(.deviceGray)
        try check((center?.whiteComponent ?? 1) < 0.1 && (margin?.whiteComponent ?? 0) > 0.9, "actual score ink on white")
        try rejects("missing page") { _ = try SheetRenderer.render(source, page: 7) }
        try rejects("size guard") { _ = try LibraryStore.read(source, limit: 1) }
    }

    static func testStudio(_ root: URL) async throws {
        let studio = Studio(store: LibraryStore(root: root))
        studio.updateMeter { $0.bpm = 144 }
        studio.activeNote = "Andante"
        studio.noteSeconds = 26
        studio.writeNote(task: false)
        studio.activeNote = "Next"
        studio.writeNote(task: true)
        let loaded = try studio.store.load()
        try check(loaded.meter.bpm == 144 && loaded.notes[1].seconds == 26, "persist meter and journal")
        try check(loaded.notes.first?.task == true && studio.noteSeconds == 0, "task distinct from timer")
        studio.space = .songs
        studio.toggle()
        studio.stop()
        try await Task.sleep(for: .milliseconds(200))
        try check(!studio.preparing && studio.playing == nil, "cancel asynchronous preparation")
        for item in Space.allCases {
            try check(NSImage(systemSymbolName: item.symbol, accessibilityDescription: nil) != nil, item.rawValue)
        }
    }
}
