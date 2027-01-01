import SwiftUI
import PDFKit
import ImageIO
import UniformTypeIdentifiers

struct MaterialDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.pdf, .image] }
    let bytes: Data

    init(bytes: Data) { self.bytes = bytes }
    init(configuration: ReadConfiguration) throws {
        guard let bytes = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        self.bytes = bytes
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: bytes)
    }

    func render(page: Int, pdf: Bool) throws -> (NativeImage, Int) {
        if pdf {
            guard let document = PDFDocument(data: bytes), !document.isLocked,
                  let sheet = document.page(at: page - 1) else {
                throw RehearsalError("잠금이 해제된 PDF인지 확인하세요.")
            }
            let size = SheetRenderer.size(sheet)
            guard size.width.isFinite, size.height.isFinite, size.width > 0, size.height > 0 else {
                throw RehearsalError("페이지 크기가 올바르지 않습니다.")
            }
            let scale = 2600 / max(size.width, size.height)
            let target = CGSize(width: size.width * scale, height: size.height * scale)
            return (sheet.thumbnail(of: target, for: .cropBox), document.pageCount)
        }
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                        kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceThumbnailMaxPixelSize: 2600]
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { throw RehearsalError("이미지 악보를 열 수 없습니다.") }
        #if os(macOS)
        return (NSImage(cgImage: image, size: .zero), 1)
        #else
        return (UIImage(cgImage: image), 1)
        #endif
    }
}

private struct MarkEditor: Identifiable {
    let id = UUID()
    var existing: MaterialMark?
    var data: MaterialMark.Content
    var scope: String
}

private struct SettingsEditor: Identifiable {
    let id = UUID()
    var snapshot: MaterialSettings
    var page: Int
    var box: MaterialSettings.Region.Box?
}

struct MaterialScoreReader: View {
    @ObservedObject var store: SharedMaterialsStore
    let score: MaterialScore
    @Binding var expanded: Bool
    @State private var settings: MaterialSettings?
    @State private var document: MaterialDocument?
    @State private var error: String?
    @State private var readID = UUID()
    @State private var reading = false
    @State private var page = 1
    @State private var pages = 1
    @State private var zoom: CGFloat = 1
    @State private var tool = 0
    @State private var shared = false
    @State private var exporting = false
    @State private var removing = false
    @State private var showMarks = false
    @State private var markEditor: MarkEditor?
    @State private var settingsEditor: SettingsEditor?

    private var editable: Bool { store.writable && settings != nil && error == nil }
    private var pageMarks: [MaterialMark] {
        guard let settings else { return [] }
        return store.marks.filter { $0.projected(in: settings, page: page) != nil }
    }

    var body: some View {
        VStack(spacing: 6) {
            if let error {
                ContentUnavailableView("악보를 불러오지 못했습니다", systemImage: "doc", description: Text(error))
            } else if let settings, let document {
                if showMarks {
                    markList
                } else {
                    MaterialCanvas(settings: settings, document: document, page: page, zoom: zoom,
                                   tool: editable ? tool : 0, shared: shared, marks: pageMarks,
                                   pending: store.pending.filter { $0.scoreID == score.id && $0.write.data.page == page },
                                   pages: $pages, completed: complete)
                        .id(page)
                }
            } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
            if tool != 0 && !showMarks {
                HStack {
                    if tool == 3 {
                        Text("지정할 마디를 사각형으로 드래그하세요.").font(.callout)
                    } else {
                        Toggle(shared ? "단원과 공유" : "나만 보기", isOn: $shared).toggleStyle(.switch)
                            .frame(minHeight: 48)
                    }
                    Spacer()
                    Button("완료") { tool = 0 }.buttonStyle(ActionStyle())
                }
            }
            toolbar
        }
        .task(id: readID) { await load() }
        // A slow file transfer may span several automatic refreshes.
        .onChange(of: store.refreshID) { _, _ in if !reading { readID = UUID() } }
        .onChange(of: store.marks.map(\.id)) { _, ids in
            if let mark = markEditor?.existing, !ids.contains(mark.id) { markEditor = nil }
        }
        .onChange(of: store.canManage) { _, value in
            if !value {
                if tool == 3 { tool = 0 }
                settingsEditor = nil
                removing = false
            }
        }
        .sheet(item: $markEditor) { editor in
            MarkForm(store: store, scoreID: score.id, editor: editor)
        }
        .sheet(item: $settingsEditor) { editor in
            MaterialSettingsForm(store: store, editor: editor)
        }
        .fileExporter(isPresented: $exporting, document: document,
                      contentType: UTType(mimeType: score.contentType) ?? .data, defaultFilename: score.filename) { result in
            if case .failure = result { store.message = "원본 파일을 저장하지 못했습니다." }
        }
        .confirmationDialog("그룹 악보를 삭제할까요?", isPresented: $removing, titleVisibility: .visible) {
            Button("악보 삭제", role: .destructive) {
                Task { await store.save { _ = try await store.request("DELETE", "/scores/\(score.id)") } }
            }
        } message: { Text("‘\(score.filename)’와 연결된 마디 위치 및 단원들의 필기가 함께 삭제됩니다.") }
    }

    private var toolbar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                GlyphButton(expanded ? "자료 탭 표시" : "악보 넓게 보기",
                            expanded ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right") {
                    expanded.toggle()
                }
                GlyphButton("이전 페이지", "chevron.left") { page -= 1 }.disabled(page == 1)
                Text("\(page) / \(pages)").monospacedDigit()
                    .overlay(alignment: .bottom) {
                        if !store.pending.isEmpty {
                            ProgressView().controlSize(.mini).offset(y: 12)
                                .accessibilityLabel("필기 \(store.pending.count)개 저장 중")
                        }
                    }
                GlyphButton("다음 페이지", "chevron.right") { page += 1 }.disabled(page >= pages)
                if !showMarks {
                    GlyphButton("필기", tool == 1 ? "pencil.circle.fill" : "pencil") {
                        tool = tool == 1 ? 0 : 1
                    }.disabled(!editable)
                    GlyphButton("누른 위치에 메모", tool == 2 ? "text.bubble.fill" : "text.bubble") {
                        tool = tool == 2 ? 0 : 2
                    }.disabled(!editable)
                }
                GlyphButton(showMarks ? "악보 보기" : "필기 목록", showMarks ? "book" : "list.bullet") {
                    showMarks.toggle()
                    tool = 0
                }.disabled(document == nil)
                Menu {
                    Button("원본 파일 저장") { exporting = true }.disabled(document == nil || error != nil)
                    if store.canManage {
                        Button("마디 위치 지정") { tool = 3; showMarks = false }.disabled(!editable)
                        Button("악보 설정") {
                            if let settings { settingsEditor = SettingsEditor(snapshot: settings, page: page) }
                        }.disabled(!editable)
                        Button("그룹 악보 삭제", role: .destructive) { removing = true }
                            .disabled(!store.writable || !store.pending.isEmpty)
                    }
                } label: { Image(systemName: "ellipsis.circle").font(.title2).frame(width: 48, height: 48) }
                    .menuStyle(.borderlessButton).fixedSize().accessibilityLabel("그룹 악보 메뉴")
                if !showMarks {
                    GlyphButton("축소", "minus.magnifyingglass") { zoom -= 0.25 }.disabled(zoom <= 1)
                    Button("\(Int(zoom * 100))%") { zoom = 1 }.buttonStyle(ActionStyle())
                    GlyphButton("확대", "plus.magnifyingglass") { zoom += 0.25 }.disabled(zoom >= 4)
                }
            }
        }.frame(height: 50).scrollBounceBehavior(.basedOnSize)
    }

    private var markList: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                Caption("\(page)쪽 필기 \(pageMarks.count)개", "pencil")
                if store.marks.contains(where: { $0.scoreId == score.id && $0.data == nil }) {
                    Text("이전 형식의 필기는 웹에서 확인하세요.").foregroundStyle(.secondary)
                }
                ForEach(pageMarks) { mark in
                    if let data = mark.data {
                        HStack {
                            VStack(alignment: .leading, spacing: 4) {
                                Caption(mark.authorName ?? "단원", mark.scope == "private" ? "lock" : "person.2")
                                Text(data.payload.text ?? "손글씨")
                                if let measure = data.measureNumber { Text("\(measure)마디").font(.caption) }
                            }
                            Spacer()
                            if store.canManage || mark.authorId == store.userID {
                                Button("편집") {
                                    markEditor = MarkEditor(existing: mark, data: data, scope: mark.scope)
                                }.buttonStyle(ActionStyle()).disabled(!editable)
                            }
                        }
                        Divider()
                    }
                }
            }
        }
    }

    private func complete(_ samples: [MaterialMark.Point]) {
        guard editable, let settings, let start = samples.first, let end = samples.last else { return }
        let scope = shared ? "project" : "private"
        if tool == 1 {
            var points = samples
            if points.count == 1 { points.append(.init(x: end.x + (end.x < 0.999 ? 0.001 : -0.001), y: end.y)) }
            let data = MaterialMark.Content(kind: "pen", page: page, payload: .init(points: points))
            store.enqueue(.init(scoreID: score.id, write: .init(scope: scope, data: data)))
        } else if tool == 2 {
            let payload = MaterialMark.Payload(x: start.x, y: start.y, text: "", anchorType: "page")
            markEditor = MarkEditor(data: .init(kind: "text", page: page, payload: payload), scope: scope)
        } else if tool == 3 && store.canManage {
            let box = MaterialSettings.Region.Box(x: min(start.x, end.x), y: min(start.y, end.y),
                                                  w: abs(end.x - start.x), h: abs(end.y - start.y))
            guard box.w > 0, box.h > 0 else { return }
            settingsEditor = SettingsEditor(snapshot: settings, page: page, box: box)
        }
    }

    private func load() async {
        struct Target: Decodable { let url: String }
        reading = true
        defer { reading = false }
        do {
            guard score.contentType == "application/pdf" || score.contentType.hasPrefix("image/") else {
                throw RehearsalError("Apple 앱에서 지원하는 악보는 PDF와 이미지입니다. 이 형식은 웹에서 열어 주세요.")
            }
            let snapshot: MaterialSettings = try await store.get("/scores/\(score.id)/settings")
            try snapshot.validate(store.repertoireID, id: score.id)
            if document == nil {
                let target: Target = try await store.get("/scores/\(score.id)/download")
                let bytes = try await store.session.transfer("GET", url: target.url)
                try store.check()
                guard !bytes.isEmpty, snapshot.score.sizeBytes.map({ $0 == bytes.count }) ?? true else {
                    throw RehearsalError("악보 원본 크기가 서버 정보와 다릅니다. 다시 내려받아 주세요.")
                }
                document = MaterialDocument(bytes: bytes)
            }
            settings = snapshot
            error = nil
        } catch let failure {
            guard !Task.isCancelled, store.current else { return }
            error = SharedMaterialsStore.explanation(failure)
            if let status = (failure as? CloudHTTPError)?.status, [401, 403, 404].contains(status) {
                document = nil
                settings = nil
                settingsEditor = nil
                markEditor = nil
            }
        }
    }
}

private struct MaterialCanvas: View {
    let settings: MaterialSettings
    let document: MaterialDocument
    let page: Int
    let zoom: CGFloat
    let tool: Int
    let shared: Bool
    let marks: [MaterialMark]
    let pending: [SharedMaterialsStore.Stroke]
    @Binding var pages: Int
    let completed: ([MaterialMark.Point]) -> Void
    @State private var image: NativeImage?
    @State private var failure: String?
    @State private var points: [MaterialMark.Point] = []

    var body: some View {
        GeometryReader { geo in
            if let image {
                let ratio = image.size.width / max(image.size.height, 1)
                let width = max(1, min(geo.size.width, geo.size.height * ratio)) * zoom
                let size = CGSize(width: width, height: width / max(0.01, ratio))
                ScrollView([.horizontal, .vertical]) {
                    ZStack {
                        #if os(macOS)
                        Image(nsImage: image).resizable()
                        #else
                        Image(uiImage: image).resizable()
                        #endif
                        Canvas { context, drawing in draw(in: &context, size: drawing) }
                        if tool != 0 {
                            #if os(iOS)
                            InkInput(sample: { append($0, size) }, finish: finish, cancel: { points = [] })
                            #else
                            Color.clear.contentShape(Rectangle()).gesture(
                                DragGesture(minimumDistance: 0).onChanged { append($0.location, size) }
                                    .onEnded { finish(at: $0.location, size: size) }
                            )
                            #endif
                        }
                    }.frame(width: size.width, height: size.height).background(.white).clipped()
                        .frame(minWidth: geo.size.width, minHeight: geo.size.height)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("\(settings.score.label) \(page)쪽, 필기 \(marks.count)개")
                }.scrollDisabled(tool != 0)
            } else if let failure { ContentUnavailableView(failure, systemImage: "doc") }
            else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .task {
            let file = document, index = page, pdf = settings.score.contentType == "application/pdf"
            do {
                let (rendered, count) = try await Task.detached { try file.render(page: index, pdf: pdf) }.value
                try Task.checkCancellation()
                image = rendered
                pages = count
            } catch { if !Task.isCancelled { failure = error.localizedDescription } }
        }
        .onChange(of: tool) { _, _ in points = [] }
    }

    private func append(_ point: CGPoint, _ size: CGSize) {
        guard size.width > 0, size.height > 0 else { return }
        let next = MaterialMark.Point(x: min(1, max(0, point.x / size.width)), y: min(1, max(0, point.y / size.height)))
        if next != points.last { points.append(next) }
    }

    private func finish() {
        completed(points)
        points = []
    }

    private func finish(at point: CGPoint, size: CGSize) {
        append(point, size)
        finish()
    }

    private func draw(in context: inout GraphicsContext, size: CGSize) {
        func position(_ point: MaterialMark.Point) -> CGPoint {
            CGPoint(x: point.x * size.width, y: point.y * size.height)
        }
        func drawStroke(_ samples: [MaterialMark.Point], color: Color) {
            guard samples.count >= 2 else { return }
            var path = Path()
            path.addLines(samples.map(position))
            context.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: max(1.5, size.width * 0.003),
                                                                          lineCap: .round, lineJoin: .round))
        }
        if tool == 3 {
            for item in settings.measureMap?.regions ?? [] where item.page == page {
                let rect = CGRect(x: item.rect.x * size.width, y: item.rect.y * size.height,
                                  width: item.rect.w * size.width, height: item.rect.h * size.height)
                context.stroke(Path(rect), with: .color(.blue))
                context.draw(Text("\(item.measureNumber)").foregroundColor(.blue), at: rect.origin, anchor: .topLeading)
            }
        }
        for mark in marks {
            guard let data = mark.projected(in: settings, page: page) else { continue }
            let color = SheetRenderer.inkColor(mark.scope == "project" ? 0 : 1)
            if let samples = data.payload.points { drawStroke(samples, color: color) }
            else if let x = data.payload.x, let y = data.payload.y, let text = data.payload.text {
                let label = Text(text).font(.system(size: max(12, size.width * 0.025), weight: .semibold)).foregroundColor(color)
                context.draw(label, at: CGPoint(x: x * size.width, y: y * size.height))
            }
        }
        for stroke in pending { drawStroke(stroke.write.data.payload.points ?? [], color: .orange) }
        if tool == 1 { drawStroke(points, color: SheetRenderer.inkColor(shared ? 0 : 1)) }
        if tool == 3, let first = points.first, let last = points.last {
            let a = position(first), b = position(last)
            let box = CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y).standardized
            context.fill(Path(box), with: .color(.blue.opacity(0.25)))
        }
    }
}

private struct MarkForm: View {
    @ObservedObject var store: SharedMaterialsStore
    let scoreID: String
    @State var editor: MarkEditor
    @State private var removing = false
    @Environment(\.dismiss) private var dismiss

    private var allowed: Bool {
        guard let mark = editor.existing else { return true }
        return store.canManage || mark.authorId == store.userID
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(editor.data.kind == "pen" ? "손글씨" : "악보 메모").font(.headline)
            if editor.data.kind != "pen" {
                TextField("메모", text: Binding(get: { editor.data.payload.text ?? "" },
                    set: { editor.data.payload.text = $0 }), axis: .vertical).lineLimit(2...5).inputStyle()
            }
            let own = editor.existing == nil || editor.existing?.authorId == store.userID
            if own {
                Toggle("단원과 공유", isOn: Binding(get: { editor.scope == "project" },
                       set: { editor.scope = $0 ? "project" : "private" })).frame(minHeight: 48)
            }
            if let error = store.message ?? store.loadError { Text(error).foregroundStyle(.red) }
            HStack {
                Button("취소") { dismiss() }.buttonStyle(ActionStyle())
                if editor.existing != nil {
                    Button("삭제") { removing = true }.buttonStyle(ActionStyle(danger: true))
                        .disabled(!allowed || !store.writable)
                }
                Spacer()
                if own || editor.data.kind != "pen" {
                    Button("저장") {
                        Task {
                            if await store.save({
                                let mark = editor.existing
                                let write = MaterialMark.Write(scope: editor.scope, data: editor.data,
                                                               expectedRevision: mark?.revision)
                                try await store.putMark(write, scoreID: mark?.scoreId ?? scoreID, id: mark?.id)
                            }) { dismiss() }
                        }
                    }.buttonStyle(ActionStyle(primary: true))
                        .disabled(!allowed || !store.writable || editor.data.payload.text?
                            .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true)
                }
            }
        }.padding(20).frame(minWidth: 280, idealWidth: 430)
        .interactiveDismissDisabled(store.writing).disabled(store.writing)
        .confirmationDialog("선택한 필기를 삭제할까요?", isPresented: $removing, titleVisibility: .visible) {
            Button("필기 삭제", role: .destructive) {
                guard let mark = editor.existing else { return }
                Task {
                    if await store.save({
                        _ = try await store.request("DELETE", "/annotations/\(mark.id)?expectedRevision=\(mark.revision)")
                        store.removeMark(mark.id, revision: mark.revision)
                    }) { dismiss() }
                }
            }
        }
    }
}

private struct MaterialSettingsForm: View {
    @ObservedObject var store: SharedMaterialsStore
    let editor: SettingsEditor
    @State private var edit: MaterialSettings.Edit
    @State private var offset: String
    @State private var measure = ""
    @Environment(\.dismiss) private var dismiss

    init(store: SharedMaterialsStore, editor: SettingsEditor) {
        self.store = store
        self.editor = editor
        let draft = MaterialSettings.Edit(editor.snapshot)
        _edit = State(initialValue: draft)
        _offset = State(initialValue: String(draft.measureNumberOffset))
    }

    private var conflict: Bool {
        editor.box != nil && edit.regions.contains { $0.page == editor.page && $0.measureNumber == Int(measure) }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("악보 설정 · \(editor.page)쪽").font(.headline)
                if editor.box != nil {
                    TextField("이 영역의 마디 번호", text: $measure).inputStyle()
                    if conflict { Text("이미 지정한 마디입니다. 이전 위치를 먼저 해제하세요.").foregroundStyle(.red) }
                } else {
                    Choice(names: ["총보", "파트보"], index: Binding(get: { edit.kind == "full" ? 0 : 1 },
                           set: { edit.kind = $0 == 0 ? "full" : "part" }))
                    TextField("악기 또는 파트 이름", text: $edit.instrument).inputStyle()
                    Text("악보 마디 번호에 더할 값").font(.callout)
                    TextField("예시 0", text: $offset).inputStyle()
                }
                if editor.snapshot.measureMap?.unmappedNumbers?.isEmpty == false {
                    Text("기존에 위치를 잃은 마디가 있습니다. 웹에서 먼저 확인하세요.").foregroundStyle(.red)
                }
                if let error = store.message ?? store.loadError { Text(error).foregroundStyle(.red) }
                HStack {
                    Button("취소") { dismiss() }.buttonStyle(ActionStyle())
                    Spacer()
                    Button("설정 저장") { Task { if await store.save(save) { dismiss() } } }
                        .buttonStyle(ActionStyle(primary: true))
                        .disabled(!store.writable || !store.canManage || Int(offset) == nil || edit.instrument.count > 120
                                  || (editor.box != nil && (Int(measure) ?? 0) < 1) || conflict
                                  || editor.snapshot.measureMap?.unmappedNumbers?.isEmpty == false)
                }
                ForEach(edit.regions.indices, id: \.self) { index in
                    if edit.regions[index].page == editor.page {
                        HStack {
                            Text("\(edit.regions[index].measureNumber)마디")
                            Spacer()
                            Button("위치 해제") { edit.regions.remove(at: index) }.buttonStyle(ActionStyle())
                        }
                    }
                }
            }.padding(20)
        }.frame(minWidth: 280, idealWidth: 430, idealHeight: 450)
        .interactiveDismissDisabled(store.writing).disabled(store.writing)
    }

    private func save() async throws {
        var body = edit
        guard let amount = Int(offset) else { throw RehearsalError("정수 값을 입력하세요.") }
        body.measureNumberOffset = amount
        if let box = editor.box, let number = Int(measure) {
            body.regions.append(.init(page: editor.page, measureNumber: number, rect: box))
        }
        let scoreID = editor.snapshot.score.id
        let raw = try await store.request("PUT", "/scores/\(scoreID)/settings", body: JSONEncoder().encode(body))
        let result = try JSONDecoder().decode(MaterialSettings.self, from: raw)
        try result.validate(store.repertoireID, id: scoreID)
    }
}
