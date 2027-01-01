import Foundation
import PDFKit

struct PracticeNote: Identifiable, Codable, Equatable {
    var id = UUID()
    var pieceID: UUID?
    var title: String
    var text: String
    var seconds: Int
    var date = Date()
    var task = false
    var done = false
}

struct Preset: Identifiable, Codable {
    var id = UUID()
    var name: String
    var meter: Meter
}

struct Mark: Identifiable, Codable, Equatable {
    var id = UUID()
    var page: Int
    var points: [CGPoint]
    var color: Int
}

struct Part: Codable, Identifiable, Equatable {
    var id = UUID()
    var pieceID: UUID?
    var name: String
    var pages: Int
    var page = 0
    var anchors: [Int: Int] = [:]
    var marks: [Mark] = []

    func page(for measure: Int) -> Int? {
        anchors.filter { $0.value <= measure }.max { $0.value < $1.value }?.key
    }

    mutating func map(_ measure: Int, to page: Int) throws {
        guard (0..<pages).contains(page), measure > 0,
              anchors.allSatisfy({ index, bar in
                  index == page || (index < page ? bar < measure : bar > measure)
              }) else { throw RehearsalError("페이지 순서대로 첫 마디 번호가 커져야 합니다.") }
        anchors[page] = measure
    }
}

// The standalone metronome's sections never become a song or change the selected score.
struct MetronomePattern: Codable, Equatable {
    var enabled = true
    var sections: [SectionDraft]
    var countIn: Int

    init(meter: Meter) {
        sections = [SectionDraft(meter: meter)]
        countIn = meter.countIn
    }

    var piece: Piece {
        Piece(title: "구간 연습", sections: sections, countMeasures: max(1, countIn))
    }
}

struct Library: Codable {
    var version = 1
    var pieces: [Piece] = []
    var presets: [Preset] = []
    var parts: [Part] = []
    var notes: [PracticeNote] = []
    var meter = Meter()
    var pattern: MetronomePattern?
    var selected: UUID?
    var lastPart: UUID?
    var volume = 0.65
    var reference = 440
    var theme = 1

    mutating func remove(_ piece: UUID) {
        pieces.removeAll { $0.id == piece }
        if selected == piece { selected = nil }
        for i in parts.indices where parts[i].pieceID == piece { parts[i].pieceID = nil }
        for i in notes.indices where notes[i].pieceID == piece { notes[i].pieceID = nil }
    }

    func validate() throws {
        func validSections(_ sections: [SectionDraft]) -> Bool {
            !sections.isEmpty && sections.allSatisfy { $0.meter.isValid && (1...999).contains($0.measures) }
        }
        guard version == 1, meter.isValid, (0...1).contains(volume), (415...466).contains(reference),
              presets.allSatisfy({ $0.meter.isValid }),
              pieces.allSatisfy({ validSections($0.sections) }),
              pattern.map({ (0...2).contains($0.countIn) && validSections($0.sections) }) ?? true,
              parts.allSatisfy({ $0.pages > 0 && (0..<$0.pages).contains($0.page) }) else {
            throw RehearsalError("보관함 형식을 확인할 수 없어 기존 자료를 보호했습니다.")
        }
    }
}

struct LibraryStore {
    let root: URL
    var file: URL { root.appendingPathComponent("Library.json") }
    func pdf(_ id: UUID) -> URL { root.appendingPathComponent(id.uuidString + ".pdf") }

    init(root: URL? = nil) {
        self.root = root ?? URL.applicationSupportDirectory.appendingPathComponent("FeelMyRythm", isDirectory: true)
    }

    func load() throws -> Library {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        guard FileManager.default.fileExists(atPath: file.path) else { return Library() }
        let result = try JSONDecoder().decode(Library.self, from: Data(contentsOf: file))
        try result.validate()
        return result
    }

    func save(_ next: Library) throws {
        try next.validate()
        try JSONEncoder().encode(next).write(to: file, options: .atomic)
    }

    static func read(_ url: URL, limit: Int) throws -> Data {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let reader = try FileHandle(forReadingFrom: url)
        defer { try? reader.close() }
        guard let data = try reader.read(upToCount: limit + 1), !data.isEmpty, data.count <= limit else {
            throw RehearsalError("빈 파일이거나 크기가 \(limit / 1_000_000)MB를 넘습니다.")
        }
        return data
    }

    static func prepareScore(_ url: URL, pieceID: UUID?) throws -> (Part, Data) {
        let bytes = try read(url, limit: 80_000_000)
        let doc: PDFDocument
        let content: Data
        if let pdf = PDFDocument(data: bytes) {
            doc = pdf
            content = bytes
        } else {
            #if os(macOS)
            let image = NSImage(data: bytes)
            #else
            let image = UIImage(data: bytes)
            #endif
            guard let image, let page = PDFPage(image: image) else {
                throw RehearsalError("PDF나 이미지 악보를 선택하세요.")
            }
            doc = PDFDocument()
            doc.insert(page, at: 0)
            guard let data = doc.dataRepresentation() else { throw RehearsalError("이미지를 PDF로 바꾸지 못했습니다.") }
            content = data
        }
        guard !doc.isLocked, doc.pageCount > 0, doc.page(at: 0) != nil else {
            throw RehearsalError("잠금이 해제된 악보를 선택하세요.")
        }
        return (Part(pieceID: pieceID, name: url.deletingPathExtension().lastPathComponent,
                     pages: doc.pageCount, anchors: [0: 1]), content)
    }
}
