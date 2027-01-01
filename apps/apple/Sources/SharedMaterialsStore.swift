import SwiftUI

struct MaterialScore: Decodable, Identifiable {
    let id, repertoireId, kind, instrument, filename, contentType, uploadStatus: String
    let sizeBytes: Int?

    var label: String {
        [kind == "full" ? "총보" : "파트보", instrument, filename].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    func validate(_ repertoire: String, id expected: String) throws {
        guard id == expected, repertoireId == repertoire, uploadStatus == "ready" else {
            throw RehearsalError("요청한 곡과 악보가 일치하지 않습니다.")
        }
    }
}

struct MaterialSettings: Decodable {
    struct Region: Codable, Equatable {
        struct Box: Codable, Equatable {
            let x, y, w, h: Double
        }
        struct Column: Codable, Equatable {
            let quarters, x: Double
        }
        let page, measureNumber: Int
        let rect: Box
        var layout: String?
        var noteColumns: [Column]?
    }

    struct Map: Decodable {
        let scoreId: String
        let revision, measureNumberOffset: Int
        let regions: [Region]
        let unmappedNumbers: [Int]?

        func center(measure: Int, page: Int) -> CGPoint? {
            let (number, overflow) = measure.subtractingReportingOverflow(measureNumberOffset)
            guard !overflow, let box = regions.first(where: { $0.measureNumber == number && $0.page == page })?.rect
            else { return nil }
            return CGPoint(x: box.x + box.w / 2, y: box.y + box.h / 2)
        }
    }

    struct Edit: Encodable {
        var kind, instrument: String
        let expectedMeasureMapRevision: Int
        var regions: [Region]
        var measureNumberOffset: Int

        init(_ snapshot: MaterialSettings) {
            kind = snapshot.score.kind
            instrument = snapshot.score.instrument
            expectedMeasureMapRevision = snapshot.measureMap?.revision ?? 0
            regions = snapshot.measureMap?.regions ?? []
            measureNumberOffset = snapshot.measureMap?.measureNumberOffset ?? 0
        }
    }

    let score: MaterialScore
    let measureMap: Map?

    func validate(_ repertoire: String, id: String) throws {
        try score.validate(repertoire, id: id)
        if let measureMap, measureMap.scoreId != id { throw RehearsalError("마디 위치가 다른 악보의 자료입니다.") }
    }
}

struct MaterialMark: Decodable, Identifiable {
    struct Point: Codable, Equatable {
        let x, y: Double
    }

    struct Payload: Codable {
        var points: [Point]?
        var x, y: Double?
        var text, anchorType, layout: String?
    }

    struct Content: Codable {
        let kind: String
        let page: Int
        var measureNumber: Int?
        var payload: Payload
    }

    struct Write: Encodable {
        let scope: String
        let data: Content
        var expectedRevision: Int?
    }

    let id, scoreId, authorId, scope: String
    let authorName: String?
    let revision: Int
    let data: Content?

    enum CodingKeys: CodingKey { case id, scoreId, authorId, scope, authorName, revision, data }

    init(from decoder: Decoder) throws {
        let row = try decoder.container(keyedBy: CodingKeys.self)
        id = try row.decode(String.self, forKey: .id)
        scoreId = try row.decode(String.self, forKey: .scoreId)
        authorId = try row.decode(String.self, forKey: .authorId)
        scope = try row.decode(String.self, forKey: .scope)
        authorName = try row.decodeIfPresent(String.self, forKey: .authorName)
        revision = try row.decode(Int.self, forKey: .revision)
        // Some older web clients stored multiple strokes in a single, read-only record.
        data = try? row.decode(Content.self, forKey: .data)
    }

    func visible(to userID: String) -> Bool {
        scope == "project" || (scope == "private" && authorId == userID)
    }

    func projected(in settings: MaterialSettings, page: Int) -> Content? {
        guard var data else { return nil }
        if data.kind != "pen", data.payload.anchorType == "measure" {
            guard let number = data.measureNumber,
                  let center = settings.measureMap?.center(measure: number, page: page) else { return nil }
            data.payload.x = center.x
            data.payload.y = center.y
        } else if scoreId != settings.score.id || data.page != page {
            return nil
        }
        return data
    }
}

struct MaterialLog: Decodable, Identifiable {
    struct Anchor: Decodable {
        let scoreId, note: String?
        let measureNumber, page: Int?
        let x, y: Double?
    }
    let id, repertoireId, authorId, authorName, content, updatedAt: String
    let anchors: [Anchor]

    var updatedLabel: String {
        let precise = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        let date = (try? precise.parse(updatedAt)) ?? (try? Date.ISO8601FormatStyle().parse(updatedAt))
        guard let value = date else { return String(updatedAt.prefix(10)) }
        return value.formatted(date: .abbreviated, time: .shortened)
    }
}

struct MaterialTodo: Decodable, Identifiable {
    let id, repertoireId, createdById, content, updatedAt: String
    let practiceLogId, assigneeId, assigneeDisplayName, dueDate: String?
    let done: Bool

    func canDelete(_ user: String, manager: Bool) -> Bool { manager || user == createdById }
    func canEdit(_ user: String, manager: Bool) -> Bool {
        canDelete(user, manager: manager) || user == assigneeId
    }
}

struct MaterialMember: Decodable {
    let userId, displayName: String
}

// Owns one visible repertoire for exactly one login. No bytes or drafts enter the personal Library.
@MainActor
final class SharedMaterialsStore: ObservableObject {
    private struct Access: Decodable {
        let role, groupId: String
    }

    let session: AppleSession
    let repertoireID, userID: String
    let generation: UUID
    private var active = true
    private var reloadID = UUID()
    private var annotationVersion = UUID()
    private var withdrawn: [String: Int] = [:]
    struct Stroke: Identifiable {
        let id = UUID()
        let scoreID: String
        let write: MaterialMark.Write
    }
    @Published private(set) var pending: [Stroke] = []
    @Published private(set) var penError: String?
    private var penTask: Task<Void, Never>?
    private var socket: AppleWireSocket?
    private var lastPong = ContinuousClock.now
    private(set) var groupID = ""
    @Published private(set) var canManage: Bool
    @Published private(set) var scores: [MaterialScore] = []
    @Published private(set) var logs: [MaterialLog] = []
    @Published private(set) var todos: [MaterialTodo] = []
    @Published private(set) var marks: [MaterialMark] = []
    @Published private(set) var loaded = false
    @Published private(set) var loading = false
    @Published private(set) var writing = false
    @Published private(set) var live = false
    @Published private(set) var refreshID = UUID()
    @Published private(set) var loadError: String?
    @Published var message: String?
    @Published var selectedID: String?

    init(session: AppleSession, repertoireID: String, canManage: Bool) {
        self.session = session
        self.repertoireID = repertoireID
        self.userID = session.account?.id ?? ""
        self.generation = session.generation
        self.canManage = canManage
    }

    var current: Bool { active && generation == session.generation && userID == session.account?.id }
    var writable: Bool { current && loaded && !writing && loadError == nil }
    var root: String { "/repertoire/\(repertoireID)" }

    func check() throws {
        try Task.checkCancellation()
        guard current else { throw CancellationError() }
    }

    func close() {
        active = false
        revoke()
    }

    private func revoke() {
        reloadID = UUID()
        penTask?.cancel()
        penTask = nil
        pending = []
        penError = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        live = false
        scores = []
        logs = []
        todos = []
        withdrawn.removeAll()
        replaceMarks([])
        selectedID = nil
        canManage = false
        loaded = false
        loading = false
    }

    static func explanation(_ error: Error) -> String {
        if let problem = error as? RehearsalError { return problem.localizedDescription }
        switch (error as? CloudHTTPError)?.status {
        case 401: return "로그인을 다시 확인하세요."
        case 403: return "이 작업을 할 권한이 없습니다. 그룹 권한을 확인하세요."
        case 404: return "이미 삭제되었거나 접근할 수 없는 자료입니다."
        case 409: return "다른 변경과 겹쳐 저장하지 못했습니다. 최신 내용을 확인한 뒤 다시 편집하세요."
        case 413: return "파일 크기가 서버 전송 한도를 초과했습니다."
        case 415, 422: return "파일 형식과 입력한 정보를 확인하세요."
        case 507: return "서버 저장 공간이 부족합니다. 관리자에게 알려 주세요."
        default: return "서버 응답을 확인하지 못했습니다. 연결 상태를 확인하고 목록을 새로고침하세요."
        }
    }

    func request(_ method: String, _ route: String, body: Data? = nil) async throws -> Data {
        try check()
        let response = try await session.request(method, route, body: body)
        try check()
        return response
    }

    func get<T: Decodable>(_ route: String) async throws -> T {
        try JSONDecoder().decode(T.self, from: await request("GET", route))
    }

    func reload() async {
        guard !writing else { return }
        await readSnapshot()
    }

    private func readSnapshot() async {
        guard current else { return }
        let ticket = UUID()
        reloadID = ticket
        loading = true
        defer { if ticket == reloadID { loading = false } }
        do {
            let access: Access = try await get(root + "/access")
            guard ticket == reloadID else { return }
            groupID = access.groupId
            canManage = ["owner", "leader"].contains(access.role)
            let markTicket = annotationVersion
            async let files: [MaterialScore] = get(root + "/scores")
            async let records: [MaterialLog] = get(root + "/logs")
            async let tasks: [MaterialTodo] = get(root + "/todos")
            async let annotations: [MaterialMark] = get(root + "/annotations")
            let (items, journal, toDo, allMarks) = try await (files, records, tasks, annotations)
            try check()
            guard ticket == reloadID else { return }
            for item in items { try item.validate(repertoireID, id: item.id) }
            guard journal.allSatisfy({ $0.repertoireId == repertoireID }),
                  toDo.allSatisfy({ $0.repertoireId == repertoireID }) else {
                throw RehearsalError("연습 기록과 현재 곡이 일치하지 않습니다.")
            }
            scores = items
            logs = journal
            todos = toDo
            if markTicket == annotationVersion { replaceMarks(allMarks) }
            if !items.contains(where: { $0.id == selectedID }) { selectedID = items.first?.id }
            loaded = true
            loadError = nil
            refreshID = UUID()
        } catch {
            guard current, !Task.isCancelled, ticket == reloadID else { return }
            if let status = (error as? CloudHTTPError)?.status, [401, 403, 404].contains(status) { revoke() }
            loadError = Self.explanation(error)
        }
    }

    func follow() async {
        active = true
        while current && !Task.isCancelled {
            await reload()
            do { try await Task.sleep(for: .seconds(20)) } catch { return }
        }
    }

    @discardableResult
    func save(_ operation: () async throws -> Void) async -> Bool {
        guard writable else { return false }
        writing = true
        // Keep the editor locked until the server has returned the new versions.
        defer { writing = false }
        reloadID = UUID()
        loading = false
        message = nil
        do {
            try await operation()
            try check()
        } catch {
            guard current, !Task.isCancelled else { return false }
            message = Self.explanation(error)
            await readSnapshot()
            return false
        }
        await readSnapshot()
        return current
    }

    func replaceMarks(_ snapshot: [MaterialMark]) {
        annotationVersion = UUID()
        marks = snapshot.filter { mark in
            mark.visible(to: userID) && mark.revision > (withdrawn[mark.id] ?? -1)
        }
    }

    func receiveMark(_ mark: MaterialMark) {
        // A delayed write response can arrive after another client made the mark private or deleted it.
        guard mark.visible(to: userID), mark.revision > (withdrawn[mark.id] ?? -1) else { return }
        annotationVersion = UUID()
        if let index = marks.firstIndex(where: { $0.id == mark.id }) {
            if mark.revision > marks[index].revision { marks[index] = mark }
        } else {
            marks.append(mark)
        }
    }

    func removeMark(_ id: String, revision: Int) {
        annotationVersion = UUID()
        withdrawn[id] = max(withdrawn[id] ?? -1, revision)
        marks.removeAll { $0.id == id && $0.revision <= revision }
    }

    func putMark(_ write: MaterialMark.Write, scoreID: String, id: String? = nil) async throws {
        let path = id.map { "/annotations/\($0)" } ?? "/scores/\(scoreID)/annotations"
        let data = try await request(id == nil ? "POST" : "PUT", path, body: JSONEncoder().encode(write))
        let mark = try JSONDecoder().decode(MaterialMark.self, from: data)
        guard mark.scoreId == scoreID, id == nil || mark.id == id else {
            throw RehearsalError("저장한 필기를 확인하지 못했습니다.")
        }
        if loaded { receiveMark(mark) }
    }

    func enqueue(_ stroke: Stroke) {
        guard writable else { return }
        pending.append(stroke)
        if penError == nil { sendStrokes() }
    }

    func sendStrokes(discardFirst: Bool = false) {
        guard penTask == nil, current, loaded else { return }
        if discardFirst && !pending.isEmpty { pending.removeFirst() }
        penError = nil
        penTask = Task {
            defer { penTask = nil }
            while let stroke = pending.first, !Task.isCancelled {
                do {
                    try await putMark(stroke.write, scoreID: stroke.scoreID)
                    if pending.first?.id == stroke.id { pending.removeFirst() }
                } catch {
                    guard current, loaded, !Task.isCancelled else { return }
                    penError = Self.explanation(error)
                    await reload()
                    return
                }
            }
        }
    }

    private struct Envelope: Decodable {
        struct Payload: Decodable {
            let repertoireId, userId, operation, annotationId, code: String?
            let annotations: [MaterialMark]?
            let annotation: MaterialMark?
            let revision: Int?
        }
        let type: String
        let payload: Payload
    }

    private func send(_ task: AppleWireSocket, _ type: String, _ payload: [String: String]) async throws {
        try check()
        let frame = try JSONSerialization.data(withJSONObject: ["type": type, "payload": payload])
        try await task.send(.string(String(decoding: frame, as: UTF8.self)))
    }

    private func listen(_ task: AppleWireSocket, token: String) async throws -> Int {
        task.maximumMessageSize = 16 * 1024 * 1024
        task.resume()
        try await send(task, "JOIN_ANNOTATIONS", ["repertoireId": repertoireID, "accessToken": token])
        lastPong = .now
        let heartbeat = Task {
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .seconds(15))
                    guard socket === task else { return }
                    if lastPong.duration(to: .now) > .seconds(35) { break }
                    try await send(task, "ANNOTATION_PING", ["nonce": UUID().uuidString])
                } catch { break }
            }
            if !Task.isCancelled { task.cancel(with: .goingAway, reason: nil) }
        }
        defer { heartbeat.cancel() }
        var joined = false
        while current && loaded && socket === task {
            let message = try await task.receive()
            try check()
            guard socket === task else { throw CancellationError() }
            let bytes: Data
            switch message {
            case .data(let data): bytes = data
            case .string(let text): bytes = Data(text.utf8)
            @unknown default: return 4400
            }
            let frame = try JSONDecoder().decode(Envelope.self, from: bytes)
            let payload = frame.payload
            if frame.type == "ERROR" {
                switch payload.code {
                case "UNAUTHORIZED": return 4401
                case "FORBIDDEN", "NOT_FOUND": return 4403
                default: return 4400
                }
            }
            if frame.type == "ANNOTATION_PONG" { lastPong = .now; continue }
            guard payload.repertoireId == repertoireID else { return 4400 }
            switch frame.type {
            case "ANNOTATION_JOINED":
                guard payload.userId == userID else { return 4403 }
                joined = true
            case "ANNOTATION_SNAPSHOT":
                guard joined, let records = payload.annotations else { return 4400 }
                replaceMarks(records)
                live = true
            case "ANNOTATION_EVENT":
                guard live, let id = payload.annotationId, let revision = payload.revision else { return 4400 }
                if payload.operation == "delete" { removeMark(id, revision: revision) }
                else if payload.operation == "upsert", let mark = payload.annotation, mark.id == id,
                        mark.revision == revision { receiveMark(mark) }
                else { return 4400 }
            default: return 4400
            }
        }
        return 1000
    }

    func stream() async {
        var refreshed = false
        var delay = 2
        while current && loaded && !Task.isCancelled {
            var code = 0
            do {
                let (task, token) = try await session.webSocket("/ws/repertoires/\(repertoireID)/annotations")
                try check()
                guard loaded else { return }
                socket = task
                defer {
                    task.cancel(with: .goingAway, reason: nil)
                    if socket === task { socket = nil; live = false }
                }
                do {
                    code = try await withTaskCancellationHandler {
                        try await listen(task, token: token)
                    } onCancel: { Task { @MainActor in task.cancel(with: .goingAway, reason: nil) } }
                } catch {
                    code = task.closeCode.rawValue
                }
                if live { delay = 2 }
            } catch {
                if let status = (error as? CloudHTTPError)?.status { code = 4000 + status }
            }
            guard current, loaded, !Task.isCancelled else { return }
            switch code {
            case 4403, 4404:
                revoke()
                loadError = "이 곡을 열 수 없습니다. 그룹 권한을 확인하세요."
                return
            case 4401:
                guard !refreshed else { return }
                refreshed = true
                do { try await session.refresh() } catch { return }
                continue
            case 4400, 1000: return
            default: break
            }
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            delay = min(30, delay * 2)
        }
    }
}
