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
            try testMetronomeDisplay()
            try testTempoDrag()
            try testTempoColors()
            try testServerRoom()
            try testSharedMaterials()
            try testConnection()
            try testMap()
            try testSectionDisplay()
            try await testMetronomePattern(root.appendingPathComponent("Standalone"))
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
        try check(taps.tap(2.02) == nil && taps.count == 3 && taps.lastTap == 2, "ignore duplicate touches")
        try check(taps.tap(7) == nil && taps.count == 1, "a pause restarts the tap sequence")
        for n in 1...8 { _ = taps.tap(7 + Double(n) / 2) }
        try check(taps.count == 9, "feedback counts beyond the averaging window")
    }

    static func testMetronomeDisplay() throws {
        let meter = Meter(bpm: 120, accents: [2, 1, 0], division: 4, countIn: 1)
        let run = Playing(id: UUID(), plan: .continuous(meter), anchor: 100, title: "Practice")
        let idle = MetronomeReading(meter: meter, run: nil, now: 100, ensemble: false)
        try check(idle.beat == 1 && idle.count == 3 && idle.bpm == 120 && idle.progress == 0, "idle meter")
        let warmup = MetronomeReading(meter: meter, run: run, now: 99.95, ensemble: false)
        try check(warmup.beat == idle.beat && warmup.caption == idle.caption && warmup.progress == 0,
                  "local startup retains the resting display until audio starts")
        func frame(_ elapsed: Double) -> MetronomeReading {
            // A selected song or ensemble may have a different meter than the device.
            MetronomeReading(meter: Meter(), run: run, now: 100 + elapsed, ensemble: true)
        }
        try check(frame(-0.05).beat == nil && frame(-0.05).progress == 0, "no premature pulse")
        try check(frame(0.7).caption == "예비박" && frame(0.7).progress == 0, "no count-in sweep")
        let first = frame(1.875)
        try check(first.beat == 1 && first.count == 3 && first.bpm == 120 && first.emphasized,
                  "first beat uses the active plan")
        try check(first.progress == 0.75, "subdivisions preserve the primary beat sweep")
        try check(frame(2).beat == 2 && !frame(2).emphasized && frame(2).progress == 0, "reset on click")
        try check(frame(2.75).beat == 3 && frame(2.75).progress == 0.5, "silent beat remains visible")
        try check(frame(3).beat == 1 && frame(3).caption == "마디 2", "display follows the next bar")
    }

    static func testTempoDrag() throws {
        var fine = TempoDrag(bpm: 100, start: .zero, center: .zero, diameter: 200)
        try check(fine.move(to: CGPoint(x: 14, y: -6)) == 110, "dial center drag")
        try check(fine.move(to: CGPoint(x: -200, y: 200)) == 20, "lower tempo bound")
        try check(fine.move(to: CGPoint(x: -198, y: 200)) == 21, "reverse at lower bound")
        var vertical = TempoDrag(bpm: 195, start: .zero, center: .zero, diameter: 200)
        try check(vertical.move(to: CGPoint(x: 0, y: -10)) == 200, "fine control reaches 200")
        try check(vertical.move(to: CGPoint(x: 0, y: -12)) == 201, "fine control continues beyond 200")
        try check(vertical.move(to: CGPoint(x: 0, y: -250)) == 300, "fine control stops at 300")
        func rim(_ degrees: Double) -> CGPoint {
            let angle = degrees * .pi / 180
            return CGPoint(x: 92 * cos(angle), y: 92 * sin(angle))
        }
        var turn = TempoDrag(bpm: 20, start: rim(140), center: .zero, diameter: 200)
        try check(turn.move(to: rim(270)) == 110, "top of the main arc is midway from 20 to 200")
        try check(turn.move(to: rim(400)) == 200, "gold arc ends at 200")
        try check(turn.move(to: rim(401)) == 201, "continue in the same gesture")
        try check(turn.move(to: rim(450)) == 250, "middle of the extension")
        try check(turn.move(to: rim(500)) == 300, "complete turn reaches 300")
        try check(turn.move(to: rim(520)) == 300, "do not wrap past 300")
        try check(turn.move(to: rim(519)) == 299, "reverse immediately at the limit")
        try check(turn.move(to: rim(420)) == 200, "reverse through the upper range")
        try check(turn.move(to: rim(290)) == 110, "reverse across the primary arc")
        try check(turn.move(to: rim(160)) == 20, "reverse across the left edge")
        var resumed = TempoDrag(bpm: 215, start: rim(170), center: .zero, diameter: 200)
        try check(resumed.move(to: rim(141)) == 190, "one move crosses both scales")
        try check(resumed.move(to: rim(170)) == 215, "resume without a jump")
    }

    static func testTempoColors() throws {
        func luminance(_ color: Color) -> Float {
            let rgb = color.resolve(in: EnvironmentValues())
            return 0.2126 * rgb.linearRed + 0.7152 * rgb.linearGreen + 0.0722 * rgb.linearBlue
        }
        try check((20...150).allSatisfy {
            let guide = TempoDialScale.Guide(bpm: Double($0))
            return guide.reach == 0 && guide.opacity == 0
        }, "no extension appears before the guide starts at 150")
        let guides = (150...200).map { TempoDialScale.Guide(bpm: Double($0)) }
        try check(guides.first?.opacity == 0 && guides.last?.opacity == 1, "guide fades in from 150 to 200")
        let landmarks: [(Double, Double)] = [(150, 200), (151, 202), (162.5, 225), (175, 250),
                                             (187.5, 275), (199, 298), (200, 300)]
        for (bpm, limit) in landmarks {
            let guide = TempoDialScale.Guide(bpm: bpm)
            let angle = TempoDialScale.mainEnd + guide.reach * (TempoDialScale.end - TempoDialScale.mainEnd)
            try check(TempoDialScale.tempo(at: angle) == limit, "guide ends at the requested graduation")
        }
        try check(zip(guides, guides.dropFirst()).allSatisfy {
            $0.opacity < $1.opacity && abs(($1.reach - $0.reach) - 0.02) < 1e-12
        }, "guide grows continuously between landmarks")
        try check(guides.dropFirst().dropLast().allSatisfy { $0.fadeStart >= 0 && $0.fadeStart < $0.reach },
                  "every partial guide fades before its limit")
        try check((200...300).allSatisfy {
            let guide = TempoDialScale.Guide(bpm: Double($0))
            return guide.reach == 1 && guide.fadeStart == 1 && guide.opacity == 1
        }, "full guide stays visible while the orange fill deepens")
        try check(TempoDialScale.extensionProgress(for: 200) == 0, "200 stays on the gold arc")
        try check(TempoDialScale.extensionProgress(for: 300) == 1, "300 reaches full color")
        for scheme in [ColorScheme.light, .dark] {
            let levels = (201...300).map { bpm in
                luminance(scheme.tempoOrange(TempoDialScale.extensionProgress(for: Double(bpm))))
            }
            try check(zip(levels, levels.dropFirst()).allSatisfy { $0 > $1 },
                      "orange darkens at each BPM in \(scheme)")
            let background = luminance(scheme.canvas)
            try check(levels.allSatisfy { (max($0, background) + 0.05) / (min($0, background) + 0.05) >= 3 },
                      "extended dial stays visible in \(scheme)")
        }
    }

    static func testSectionDisplay() throws {
        let piece = Piece(title: "Changes", sections: [
            SectionDraft(measures: 8, meter: Meter(bpm: 120)),
            SectionDraft(measures: 8, meter: Meter(bpm: 60, accents: [2,1,1]))
        ])
        let json = try piece.json()
        let plan = try ScoreClock.compile(json, start: 8, countIn: false)
        let run = Playing(id: UUID(), plan: plan, anchor: 100, title: piece.title)
        let before = MetronomeReading(meter: Meter(), run: run, now: 101.999, ensemble: false)
        let after = MetronomeReading(meter: Meter(), run: run, now: 102, ensemble: false)
        try check(before.caption == "마디 8" && before.beat == 4 && before.signature == "4/4" && before.bpm == 120,
                  "last beat before a meter and tempo change")
        try check(after.caption == "마디 9" && after.beat == 1 && after.count == 3 &&
                  after.signature == "3/4" && after.bpm == 60 && after.progress == 0,
                  "meter, lights, tempo and sweep change together")
        let loop = try ScoreClock.compile(json, loop: PracticeRange(startMeasure: 8, endMeasure: 9, times: 2),
                                          countIn: false, speed: 0.5)
        try check(loop.location(4).pulse.signature == "3/4" && loop.location(4).pulse.bpm == 30 &&
                  loop.location(10).pulse.signature == "4/4", "loop restores the starting signature at practice speed")

        // In an imported compound meter the written numerator differs from the click count.
        var map = try JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
        var sections = map["sections"] as! [[String: Any]]
        sections[1]["timeSignature"] = ["num": 6, "denom": 8]
        sections[1]["beatUnit"] = "dottedQuarter"
        sections[1]["accentPattern"] = [2,1]
        map["sections"] = sections
        let grouped = String(decoding: try JSONSerialization.data(withJSONObject: map), as: UTF8.self)
        let six = try ScoreClock.compile(grouped, start: 9)
        try check(six.pulses.prefix(3).map(\.kind) == [4,4,2] &&
                  six.pulses.allSatisfy { $0.signature == "6/8" && $0.count == 2 },
                  "count-in and music retain the written signature separately from pulses")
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

    static func testMetronomePattern(_ root: URL) async throws {
        let store = LibraryStore(root: root)
        let studio = Studio(store: store)
        studio.updateMeter { $0.bpm = 135 }
        var pattern = MetronomePattern(meter: studio.meter)
        pattern.sections.append(SectionDraft(measures: 2, meter: Meter(bpm: 60, accents: [2,1,1])))
        try await studio.applyPattern(pattern)
        try check(studio.piece == nil && studio.library.pieces.isEmpty && !studio.canEditTempo,
                  "a standalone pattern needs no selected or saved song")
        let restored = Studio(store: store)
        try check(restored.activePattern == pattern, "local pattern survives reopening")
        restored.tap(at: 1)
        try check(restored.tapTempo.count == 0, "a section plan cannot be retimed by tapping")
        var invalid = pattern
        invalid.sections.removeAll()
        var rejected = false
        do { try await restored.applyPattern(invalid) } catch { rejected = true }
        let persisted = try store.load()
        try check(rejected && restored.activePattern == pattern && persisted.pattern == pattern,
                  "invalid edit preserves the previous pattern")
        let song = Piece(title: "Independent song")
        try check(restored.savePiece(song, total: song.total), "save a library song separately")
        try await restored.applyPattern(nil)
        try check(restored.activePattern == nil && restored.canEditTempo && restored.meter.bpm == 135 &&
                  restored.library.pattern?.sections == pattern.sections && restored.piece == song,
                  "basic mode restores the free tempo without losing sections or changing the selected song")
        restored.space = .songs
        restored.toggle()
        restored.stop()
        try await Task.sleep(for: .milliseconds(120))
        try check(restored.space == .songs && !restored.preparing && restored.playing == nil,
                  "cancelled song preparation never navigates to the metronome")
    }

    static func testStudio(_ root: URL) async throws {
        let studio = Studio(store: LibraryStore(root: root))
        studio.updateMeter { $0.bpm = 144 }
        studio.tap(at: 1)
        try check(studio.tapTempo.count == 1 && studio.meter.bpm == 144, "first tap is just the reference")
        studio.tap(at: 1.5)
        try check(studio.tapTempo.count == 2 && studio.meter.bpm == 120, "second tap applies tempo")
        studio.resetTaps()
        studio.tap(at: 1.8)
        try check(studio.tapTempo.count == 1 && studio.meter.bpm == 120, "reopening discards the old interval")
        studio.memberPlayback = true
        studio.tap(at: 2.1)
        try check(studio.tapTempo.count == 1 && studio.meter.bpm == 120, "locked playback ignores tap tempo")
        studio.memberPlayback = false
        studio.resetTaps()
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
