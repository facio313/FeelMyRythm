import SwiftUI
import AVFoundation

enum Space: String, CaseIterable, Identifiable {
    case click = "메트로놈", songs = "곡 보관함", scores = "악보", band = "합주"
    case diary = "연습 일지", tuner = "튜너", settings = "설정", cloud = "그룹"
    var id: String { rawValue }
    var symbol: String {
        switch self {
        case .click: "metronome"
        case .songs: "music.note.list"
        case .scores: "book"
        case .band: "person.2.wave.2"
        case .diary: "calendar"
        case .tuner: "tuningfork"
        case .settings: "gearshape"
        case .cloud: "person.3"
        }
    }
}

@MainActor
final class Studio: ObservableObject {
    @Published private(set) var library = Library()
    @Published private var destination = Space.click
    var sharedWritePending = false
    var space: Space {
        get { destination }
        set {
            guard newValue != destination else { return }
            if destination == .cloud && sharedWritePending {
                message = "전송 중인 자료가 있습니다. 저장 결과를 확인한 뒤 이동하세요."
                return
            }
            if destination == .click { returnToSongs = false }
            destination = newValue
        }
    }
    @Published var message: String?
    @Published var playing: Playing?
    @Published var preparing = false
    @Published var range = PracticeRange()
    @Published var looping = false
    @Published var countIn = true
    @Published var speed = 100
    @Published var start = 1
    @Published var length = 1
    @Published var activeNote = ""
    @Published var noteSeconds = 0
    @Published var runningSince: Date?
    @Published var following = true
    @Published var memberPlayback = false
    @Published var sharing = false
    let tuner = Tuner()
    let store: LibraryStore
    let output = ClickOutput()
    let power = PracticePower()
    @Published private(set) var tapTempo = TapTempo()
    private var request = UUID()
    private var returnToSongs = false
    private var writable = true

    var piece: Piece? { library.pieces.first { $0.id == library.selected } }
    var part: Part? { library.parts.first { $0.id == library.lastPart } }
    var meter: Meter { library.meter }
    var mode: ColorScheme? { library.theme == 0 ? nil : library.theme == 1 ? .dark : .light }
    var locked: Bool { memberPlayback || sharing }
    var activePattern: MetronomePattern? { library.pattern?.enabled == true ? library.pattern : nil }
    var canEditTempo: Bool {
        space == .click && activePattern == nil && !locked && !preparing && playing?.plan.repeats != false
    }
    var showPiece: Bool { piece != nil && space != .click && space != .tuner }
    var elapsedSeconds: Int { noteSeconds + max(0, Int(runningSince.map { -$0.timeIntervalSinceNow } ?? 0)) }

    init(store: LibraryStore = LibraryStore()) {
        self.store = store
        do {
            library = try store.load()
            if let piece { resolveLength(piece) }
        } catch {
            writable = false
            message = "보관함을 열지 못해 덮어쓰기를 차단했습니다. \(error.localizedDescription)"
        }
    }

    @discardableResult
    func save(_ change: (inout Library) throws -> Void) -> Bool {
        do {
            guard writable else { throw RehearsalError("보관함을 읽을 수 없습니다. 원본 파일을 확인하세요.") }
            var next = library
            try change(&next)
            try store.save(next)
            library = next
            return true
        } catch {
            message = error.localizedDescription
            return false
        }
    }

    func updateMeter(_ change: (inout Meter) -> Void) {
        guard !locked else { return }
        var next = meter
        change(&next)
        var live = next
        live.countIn = meter.countIn
        let adjust = live != meter && playing?.plan.repeats == true
        guard next != meter, next.isValid, save({ $0.meter = next }) else { return }
        if adjust { playing = output.adjust(live) }
    }

    func resetTaps() {
        if tapTempo.count > 0 { tapTempo = TapTempo() }
    }

    func applyPattern(_ draft: MetronomePattern?) async throws {
        if let draft {
            try await Task.detached {
                _ = try ScoreClock.compile(draft.piece.json(), countIn: draft.countIn > 0)
            }.value
        }
        guard space == .click, !locked, !preparing, playing == nil else {
            throw RehearsalError("재생을 멈춘 뒤 구간 설정을 적용하세요.")
        }
        guard save({ shelf in
            if let draft { shelf.pattern = draft }
            shelf.pattern?.enabled = draft != nil
        }) else { throw RehearsalError(message ?? "박자 설정을 저장할 수 없습니다.") }
        resetTaps()
    }

    func tap(at time: Double = mediaTime()) {
        guard canEditTempo else { return }
        if let bpm = tapTempo.tap(time) { updateMeter { $0.bpm = bpm } }
    }

    func volume(_ value: Double) {
        if save({ $0.volume = value }) { output.setVolume(value) }
    }

    func select(_ song: Piece?) {
        guard !locked else { return }
        stop()
        if save({ shelf in
            shelf.selected = song?.id
            if let song { shelf.lastPart = shelf.parts.first { $0.pieceID == song.id }?.id }
        }) {
            resetOptions()
            if let song { resolveLength(song) }
        }
    }

    func resetOptions(total: Int = 1) {
        length = total
        start = 1
        range = PracticeRange(endMeasure: total)
        looping = false
        countIn = true
        speed = 100
        following = true
    }

    func resolveLength(_ song: Piece) {
        if let raw = song.imported,
           let fields = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any],
           let total = fields["totalMeasures"] as? Int, (1...100000).contains(total) {
            resetOptions(total: total)
        } else { resetOptions(total: song.total) }
    }

    func savePiece(_ song: Piece, total: Int) -> Bool {
        guard !locked else { return false }
        stop()
        if save({ shelf in
            if let i = shelf.pieces.firstIndex(where: { $0.id == song.id }) { shelf.pieces[i] = song }
            else { shelf.pieces.insert(song, at: 0) }
            shelf.selected = song.id
            shelf.lastPart = shelf.parts.first { $0.pieceID == song.id }?.id
        }) {
            resetOptions(total: total)
            return true
        }
        return false
    }

    func updatePart(_ change: (inout Part) throws -> Void) {
        guard let part else { return }
        save { shelf in
            if let i = shelf.parts.firstIndex(where: { $0.id == part.id }) { try change(&shelf.parts[i]) }
        }
    }

    func selectPart(_ part: Part) {
        guard !locked else { return }
        if library.selected != part.pieceID {
            select(library.pieces.first { $0.id == part.pieceID })
        }
        save { $0.lastPart = part.id }
        following = true
    }

    func addScore(_ url: URL) async {
        let song = piece?.id
        do {
            let (part, data) = try await Task.detached { try LibraryStore.prepareScore(url, pieceID: song) }.value
            guard song == piece?.id else {
                throw RehearsalError("곡이 바뀌어 악보 추가를 중지했습니다. 곡을 확인하고 다시 가져오세요.")
            }
            let file = store.pdf(part.id)
            try data.write(to: file, options: [.atomic])
            if !save({ shelf in
                shelf.parts.insert(part, at: 0)
                shelf.lastPart = part.id
            }) { try FileManager.default.removeItem(at: file) }
            following = true
        } catch { message = error.localizedDescription }
    }

    func deletePart(_ id: UUID) {
        if save({ shelf in
            shelf.parts.removeAll { $0.id == id }
            shelf.lastPart = shelf.parts.first { $0.pieceID == shelf.selected }?.id
        }) {
            do { try FileManager.default.removeItem(at: store.pdf(id)) }
            catch { message = "목록에서 제거했지만 악보 사본을 삭제하지 못했습니다. \(error.localizedDescription)" }
        }
    }

    func toggle() {
        guard !locked else { space = .band; return }
        if playing != nil || preparing { stop(); return }
        if space == .click, let pattern = activePattern {
            prepare(pattern.piece, from: 1, loop: nil, intro: pattern.countIn > 0, factor: 1)
        } else if showPiece, let piece {
            prepare(piece, from: start, loop: looping ? range : nil, intro: countIn, factor: Double(speed) / 100)
        } else {
            play(.continuous(meter), title: "자유 연습")
        }
    }

    private func prepare(_ piece: Piece, from: Int, loop: PracticeRange?, intro: Bool, factor: Double) {
        let fromSongs = space == .songs
        let token = UUID()
        request = token
        preparing = true
        Task {
            do {
                let plan = try await Task.detached {
                    try ScoreClock.compile(piece.json(), start: from, loop: loop, countIn: intro, speed: factor)
                }.value
                guard request == token else { return }
                play(plan, title: piece.title)
                if fromSongs && space == .songs && playing != nil {
                    returnToSongs = true
                    space = .click
                }
            } catch {
                if request == token { preparing = false; message = error.localizedDescription }
            }
        }
    }

    func play(_ plan: PlayPlan, title: String, anchor: Double? = nil, ended: ((String?) -> Void)? = nil) {
        request = UUID()
        returnToSongs = false
        tuner.stop()
        preparing = false
        do {
            let run = try output.play(plan: plan, title: title, volume: library.volume, anchor: anchor) { [weak self] id, reason in
                Task { @MainActor [weak self] in
                    guard let self, self.playing?.id == id else { return }
                    self.stop()
                    ended?(reason)
                    if let reason { self.message = reason }
                }
            }
            playing = run
            following = true
            power.set(true)
        } catch {
            stop()
            message = error.localizedDescription
        }
    }

    func stop() {
        request = UUID()
        preparing = false
        playing = nil
        output.stop()
        power.set(false)
        if returnToSongs { space = .songs }
    }

    func pauseNotes() {
        noteSeconds = elapsedSeconds
        runningSince = nil
    }

    func writeNote(task: Bool) {
        let text = activeNote.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || (!task && elapsedSeconds > 0) else { return }
        let note = PracticeNote(pieceID: piece?.id, title: piece?.title ?? "자유 연습", text: text,
                                seconds: task ? 0 : elapsedSeconds, task: task)
        if save({ $0.notes.insert(note, at: 0) }) {
            activeNote = ""
            if !task { runningSince = nil; noteSeconds = 0 }
        }
    }
}
