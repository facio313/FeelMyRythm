import SwiftUI
import UniformTypeIdentifiers

struct ExportFile: FileDocument {
    static var readableContentTypes: [UTType] { [.json, .pdf] }
    let data: Data
    init(_ data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        self.data = data
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

struct SongsView: View {
    @ObservedObject var studio: Studio
    @State private var draft: Piece?
    @State private var search = ""
    @State private var importing = false
    @State private var exporting = false
    @State private var exportFile: ExportFile?
    @State private var removing: Piece?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Button { importing = true } label: { Label("가져오기", systemImage: "square.and.arrow.down") }
                        .buttonStyle(ActionStyle())
                    Spacer()
                    Button {
                        var song = Piece(title: "")
                        song.sections[0].meter = studio.meter
                        draft = song
                    } label: { Label("새 곡", systemImage: "plus") }.buttonStyle(ActionStyle(primary: true))
                }.disabled(studio.locked)
                if studio.locked { Text("합주를 마치면 곡을 바꿀 수 있습니다.").foregroundStyle(.secondary) }
                if let song = studio.piece {
                    Surface { player(song) }
                }
                if studio.library.pieces.isEmpty {
                    ContentUnavailableView("첫 곡을 추가하세요", systemImage: "music.note.list",
                        description: Text("구간별 박자와 속도를 정하거나 FeelMyRythm의 템포맵 JSON을 가져올 수 있습니다."))
                        .padding(.top, 56)
                } else {
                    TextField("곡 검색", text: $search).inputStyle()
                    ForEach(studio.library.pieces.filter { search.isEmpty || $0.title.localizedCaseInsensitiveContains(search) }) { song in
                        HStack {
                            Button { studio.select(song) } label: {
                                HStack(spacing: 12) {
                                    Image(systemName: studio.piece?.id == song.id ? "checkmark.circle.fill" : "music.note")
                                        .foregroundStyle(.tint).frame(width: 25)
                                    VStack(alignment: .leading, spacing: 5) {
                                        Text(song.title).font(.headline)
                                        Text(song.imported == nil ? "\(song.total)마디 · \(song.sections.count)개 구간" : "가져온 템포맵")
                                            .font(.callout).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                }.frame(minHeight: 54).contentShape(Rectangle())
                            }.buttonStyle(.plain)
                            Menu {
                                Button("편집") { draft = song }
                                Button("복제") {
                                    var copy = song
                                    copy.id = UUID()
                                    copy.title += " 사본"
                                    draft = copy
                                }
                                Button("삭제", role: .destructive) { removing = song }
                            } label: { Image(systemName: "ellipsis.circle").frame(width: 48, height: 48) }
                                .menuStyle(.borderlessButton).fixedSize().accessibilityLabel(song.title + " 메뉴")
                        }.disabled(studio.locked)
                        Divider()
                    }
                }
            }.readingWidth()
        }
        .sheet(item: $draft) { song in PieceEditor(studio: studio, draft: song) }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.json]) { result in
            do {
                let url = try result.get()
                let data = try LibraryStore.read(url, limit: 2_000_000)
                guard let json = String(data: data, encoding: .utf8) else { throw RehearsalError("UTF-8 JSON 파일을 선택하세요.") }
                draft = Piece(title: url.deletingPathExtension().lastPathComponent, imported: json)
            } catch { studio.message = error.localizedDescription }
        }
        .fileExporter(isPresented: $exporting, document: exportFile, contentType: .json,
                      defaultFilename: studio.piece?.title ?? "TempoMap") { result in
            if case .failure(let error) = result { studio.message = error.localizedDescription }
        }
        .confirmationDialog("곡 삭제", isPresented: Binding(get: { removing != nil },
                    set: { if !$0 { removing = nil } }), presenting: removing) { song in
            Button("‘\(song.title)’ 삭제", role: .destructive) {
                if studio.piece?.id == song.id { studio.stop() }
                studio.save { $0.remove(song.id) }
            }
        } message: { _ in Text("곡의 템포맵을 삭제합니다. 악보와 연습 기록은 보관합니다.") }
    }

    func player(_ song: Piece) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                VStack(alignment: .leading, spacing: 6) {
                    Caption("선택한 곡 · \(studio.length)마디", "music.note")
                    Text(song.title).font(.title2.bold())
                }
                Spacer()
                GlyphButton("템포맵 편집", "pencil") { draft = song }.disabled(studio.locked)
                GlyphButton("JSON 내보내기", "square.and.arrow.up") {
                    do { exportFile = ExportFile(Data(try song.json().utf8)); exporting = true }
                    catch { studio.message = error.localizedDescription }
                }
            }
            if song.imported == nil {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(Array(song.sections.enumerated()), id: \.element.id) { i, section in
                            Button {
                                studio.looping = false
                                studio.start = 1 + song.sections.prefix(i).reduce(0) { $0 + $1.measures }
                            } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(section.label.isEmpty ? "구간 \(i + 1)" : section.label).fontWeight(.medium)
                                    Text("\(section.meter.bpm) BPM · \(section.meter.signature)").font(.caption)
                                }.padding(10).background(Color.soft, in: RoundedRectangle(cornerRadius: 12))
                            }.buttonStyle(.plain)
                        }
                    }
                }.disabled(studio.playing != nil || studio.locked)
            }
            Divider()
            VStack(spacing: 10) {
                Toggle("예비박", isOn: $studio.countIn)
                Toggle("구간 반복", isOn: $studio.looping)
                if studio.looping {
                    Counter(label: "첫 마디", value: $studio.range.startMeasure, bounds: 1...studio.range.endMeasure)
                    Counter(label: "끝 마디", value: $studio.range.endMeasure, bounds: studio.range.startMeasure...studio.length)
                    Counter(label: "연주 횟수", value: $studio.range.times, bounds: 1...8)
                } else {
                    Counter(label: "시작 마디", value: $studio.start, bounds: 1...studio.length)
                    if studio.length > 12 {
                        Slider(value: Binding(get: { Double(studio.start) }, set: { studio.start = Int($0) }),
                               in: 1...Double(studio.length), step: 1).accessibilityLabel("시작 마디")
                    }
                }
                HStack {
                    Text("속도")
                    Slider(value: Binding(get: { Double(studio.speed) }, set: { studio.speed = Int($0) }),
                           in: 25...200, step: 5).accessibilityLabel("연습 속도")
                    Button("\(studio.speed)%") { studio.speed = 100 }.buttonStyle(ActionStyle()).help("기본 속도로 복원")
                }
            }.toggleStyle(.switch).disabled(studio.playing != nil || studio.preparing || studio.locked)
            if studio.playing != nil { BeatStrip(studio: studio) }
            HStack {
                Button { studio.space = .scores } label: { Label("악보", systemImage: "book") }
                    .buttonStyle(ActionStyle())
                PlayButton(studio: studio)
            }
        }
    }
}
