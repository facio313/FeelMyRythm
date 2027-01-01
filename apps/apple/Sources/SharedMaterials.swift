import SwiftUI
import UniformTypeIdentifiers
import PDFKit
import ImageIO

struct SharedMaterialsBusyKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

struct SharedMaterialsView: View {
    let studio: Studio
    @ObservedObject var session: AppleSession
    let repertoireID, title: String
    let canManage: Bool

    var body: some View {
        if let account = session.account {
            MaterialsPanel(session: session, repertoireID: repertoireID, title: title, canManage: canManage)
                .id("\(session.generation)/\(account.id)/\(repertoireID)")
        } else {
            ContentUnavailableView("로그인이 필요합니다", systemImage: "person.crop.circle")
        }
    }
}

private struct MaterialsPanel: View {
    @StateObject private var store: SharedMaterialsStore
    @Environment(\.scenePhase) private var scene
    @State private var tab = 0
    @State private var expanded = false
    let title: String

    init(session: AppleSession, repertoireID: String, title: String, canManage: Bool) {
        self.title = title
        _store = StateObject(wrappedValue: SharedMaterialsStore(session: session, repertoireID: repertoireID,
                                                               canManage: canManage))
    }

    var body: some View {
        VStack(spacing: 8) {
            if !expanded {
                HStack(spacing: 8) {
                    if store.loaded {
                        Choice(names: ["악보", "연습 일지", "할 일"], index: $tab)
                    } else {
                        Text("그룹 자료").font(.headline)
                        Spacer()
                    }
                    if busy || store.loading {
                        ProgressView().controlSize(.small).frame(width: 48, height: 48)
                    } else {
                        GlyphButton("\(title) 자료 새로고침", "arrow.clockwise") { Task { await store.reload() } }
                    }
                }
            }
            if let error = store.loadError {
                Text(error).font(.callout).foregroundStyle(.red)
            }
            if let message = store.message {
                HStack {
                    Text(message).font(.callout)
                    Spacer()
                    GlyphButton("안내 닫기", "xmark") { store.message = nil }
                }
            }
            if let failure = store.penError { pendingView(failure) }
            if store.loaded {
                if tab == 0 {
                    MaterialScoreList(store: store, expanded: $expanded)
                } else {
                    MaterialJournal(store: store, tasks: tab == 2).id(tab)
                }
            } else if store.loading {
                ProgressView("그룹 자료 불러오는 중")
            }
            Spacer(minLength: 0)
        }.padding(.horizontal, 14).padding(.vertical, 8)
        .task(id: scene) { if scene == .active { await store.follow() } }
        .task(id: store.loaded && scene == .active) {
            if store.loaded && scene == .active { await store.stream() }
        }
        .onChange(of: store.selectedID) { _, id in if id == nil { expanded = false } }
        .preference(key: SharedMaterialsBusyKey.self, value: store.writing || !store.pending.isEmpty)
        .interactiveDismissDisabled(busy)
        .onDisappear { store.close() }
    }

    private var busy: Bool { store.writing || (!store.pending.isEmpty && store.penError == nil) }

    private func pendingView(_ failure: String) -> some View {
        VStack {
            Text("필기 저장 결과를 확인하세요. " + failure).foregroundStyle(.red).font(.callout)
            HStack {
                Button("첫 획 버리기") { store.sendStrokes(discardFirst: true) }.buttonStyle(ActionStyle())
                Button("다시 보내기") { store.sendStrokes() }.buttonStyle(ActionStyle()).disabled(!store.writable)
            }
        }
    }
}

private struct MaterialScoreList: View {
    @ObservedObject var store: SharedMaterialsStore
    @Binding var expanded: Bool
    @State private var importing = false
    @State private var choice: UploadChoice?
    @State private var reading = false

    var body: some View {
        VStack(spacing: 4) {
            if !expanded {
                HStack {
                    Menu {
                        ForEach(store.scores) { item in
                            Button(item.label) { store.selectedID = item.id }
                        }
                    } label: {
                        Label(store.scores.first { $0.id == store.selectedID }?.label ?? "악보 선택", systemImage: "book")
                            .lineLimit(1).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                    }.disabled(store.scores.isEmpty || store.writing)
                    Image(systemName: store.live ? "dot.radiowaves.left.and.right" : "arrow.triangle.2.circlepath")
                        .foregroundStyle(.secondary)
                        .accessibilityLabel(store.live ? "실시간 필기" : "주기적 동기화")
                        .help(store.live ? "실시간 필기" : "주기적 동기화")
                    if store.canManage {
                        if reading { ProgressView().controlSize(.small) }
                        GlyphButton("그룹에 악보 올리기", "plus") { importing = true }
                            .disabled(reading || !store.writable)
                    }
                }
            }
            if let score = store.scores.first(where: { $0.id == store.selectedID }) {
                MaterialScoreReader(store: store, score: score, expanded: $expanded).id(score.id)
            } else {
                ContentUnavailableView("그룹 악보가 없습니다", systemImage: "music.note.list",
                    description: Text(store.canManage ? "추가 버튼으로 PDF나 이미지 파일을 올리세요." : "리더가 올린 악보가 여기에 표시됩니다."))
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.pdf, .image]) { result in
            Task {
                reading = true
                defer { reading = false }
                do {
                    let url = try result.get()
                    let file = try await Task.detached { try UploadChoice.read(url) }.value
                    try store.check()
                    if store.canManage { choice = file }
                } catch {
                    if store.current && (error as? CocoaError)?.code != .userCancelled {
                        store.message = (error as? RehearsalError)?.localizedDescription ?? "선택한 파일을 읽지 못했습니다."
                    }
                }
            }
        }
        .sheet(item: $choice) { file in MaterialUploadForm(store: store, file: file) }
        .onChange(of: store.canManage) { _, allowed in if !allowed { choice = nil } }
    }
}

struct UploadChoice: Identifiable {
    let id = UUID()
    let bytes: Data
    let filename, contentType: String

    static func read(_ url: URL) throws -> Self {
        let bytes = try LibraryStore.read(url, limit: 80_000_000)
        let type: String
        if bytes.prefix(1024).range(of: Data("%PDF-".utf8)) != nil,
           let pdf = PDFDocument(data: bytes), !pdf.isLocked, pdf.pageCount > 0 {
            type = "application/pdf"
        } else if let image = CGImageSourceCreateWithData(bytes as CFData, nil),
                  let identifier = CGImageSourceGetType(image), let imageType = UTType(identifier as String),
                  imageType.conforms(to: .image), let mime = imageType.preferredMIMEType {
            type = mime
        } else { throw RehearsalError("열 수 있는 PDF 또는 이미지 파일을 선택하세요.") }
        return UploadChoice(bytes: bytes, filename: url.lastPathComponent, contentType: type)
    }

    struct Target: Decodable {
        let scoreId, uploadUrl, method: String
        let headers, fields: [String: String]
    }

    func transferBody(_ target: Target) throws -> (Data, String) {
        if target.method == "PUT", target.headers["Content-Type"] == contentType {
            return (bytes, contentType)
        }
        guard target.method == "POST", target.fields["Content-Type"] == contentType else {
            throw RehearsalError("서버가 요청한 악보 형식을 확인할 수 없습니다.")
        }
        let boundary = "fmr-" + UUID().uuidString
        var data = Data()
        func append(_ string: String) { data.append(contentsOf: string.utf8) }
        for (key, value) in target.fields.sorted(by: { $0.key < $1.key }) {
            guard key.rangeOfCharacter(from: CharacterSet(charactersIn: "\"\r\n")) == nil else {
                throw RehearsalError("잘못된 파일 전송 항목입니다.")
            }
            append("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(key)\"\r\n\r\n\(value)\r\n")
        }
        append("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"score\"\r\n")
        append("Content-Type: \(contentType)\r\n\r\n")
        data.append(bytes)
        append("\r\n--\(boundary)--\r\n")
        return (data, "multipart/form-data; boundary=\(boundary)")
    }

    @MainActor
    func upload(_ store: SharedMaterialsStore, kind: String, instrument: String) async throws -> String {
        let metadata: [String: Any] = ["kind": kind, "instrument": instrument, "filename": filename,
                                       "sizeBytes": bytes.count, "contentType": contentType]
        let raw = try await store.request("POST", store.root + "/scores/presign",
                                          body: JSONSerialization.data(withJSONObject: metadata))
        let target = try JSONDecoder().decode(Target.self, from: raw)
        let path = "/scores/\(target.scoreId)"
        do {
            let (body, type) = try transferBody(target)
            try store.check()
            _ = try await store.session.transfer(target.method, url: target.uploadUrl, body: body, contentType: type)
            try store.check()
        } catch {
            // No completion request has been sent. Never remove a committed score on an uncertain response.
            if store.current {
                do { _ = try await store.request("DELETE", path + "?pendingOnly=true") }
                catch { throw RehearsalError("전송이 중단되어 임시 파일 정리를 확인하지 못했습니다.") }
            }
            throw error
        }

        let body = try JSONEncoder().encode(["sizeBytes": bytes.count])
        for attempt in 0..<2 {
            do {
                let result = try await store.request("POST", path + "/complete", body: body)
                let score = try JSONDecoder().decode(MaterialScore.self, from: result)
                try score.validate(store.repertoireID, id: target.scoreId)
                return score.id
            } catch {
                try store.check()
                if let status = (error as? CloudHTTPError)?.status, (status < 500 && status != 408) || status == 507 {
                    throw error
                }
                if attempt == 1 {
                    do {
                        let score: MaterialScore = try await store.get(path)
                        try score.validate(store.repertoireID, id: target.scoreId)
                        return score.id
                    } catch {
                        throw RehearsalError("등록 결과를 확인하지 못했습니다. 다시 올리기 전에 목록을 새로고침하세요.")
                    }
                }
            }
        }
        throw RehearsalError("등록을 확인하지 못했습니다.")
    }
}

private struct MaterialUploadForm: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var store: SharedMaterialsStore
    let file: UploadChoice
    @State private var kind = 0
    @State private var instrument = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("그룹에 악보 올리기").font(.headline)
            Text(file.filename).lineLimit(2)
            Text("이 곡을 열 수 있는 단원 모두가 원본을 볼 수 있습니다.").foregroundStyle(.secondary)
            Choice(names: ["총보", "파트보"], index: $kind)
            TextField("악기 또는 파트 이름", text: $instrument).inputStyle()
            if let problem = store.message ?? store.loadError { Text(problem).foregroundStyle(.red) }
            HStack {
                Button("취소") { dismiss() }.buttonStyle(ActionStyle()).disabled(store.writing)
                Spacer()
                if store.writing { ProgressView() }
                Button("올리기") {
                    Task {
                        if await store.save({
                            store.selectedID = try await file.upload(store, kind: kind == 0 ? "full" : "part",
                                                                     instrument: instrument)
                        }) { dismiss() }
                    }
                }.buttonStyle(ActionStyle(primary: true))
                    .disabled(!store.writable || !store.canManage || instrument.count > 120)
            }
        }.padding(20).frame(minWidth: 280, idealWidth: 430).interactiveDismissDisabled(store.writing)
    }
}
