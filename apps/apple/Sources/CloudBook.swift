import SwiftUI

struct RemoteGroup: Codable, Identifiable {
    let id, name, description, myRole: String
    var owner: Bool { myRole == "owner" }
    var manages: Bool { owner || myRole == "leader" }
}

struct RemotePlayer: Codable, Identifiable {
    let userId, displayName, email, role: String
    var id: String { userId }
}

struct RemoteProject: Codable, Identifiable {
    let id, name, description, groupId: String
}

struct RemoteWork: Codable, Identifiable {
    let id, title, composer, notes, projectId: String
    let currentTempoMapRevision, scoreCount, openTodoCount: Int
}

struct RemoteChart: Equatable {
    let revision: Int
    let text: String

    static func parse(_ data: Data, workID: String) throws -> Self {
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              root["repertoireId"] as? String == workID, let revision = root["revision"] as? Int,
              let map = root["data"] as? [String: Any], map["repertoireItemId"] as? String == workID,
              map["revision"] as? Int == revision, revision > 0 else {
            throw RehearsalError("곡과 템포맵의 버전이 일치하지 않습니다.")
        }
        let raw = try JSONSerialization.data(withJSONObject: map, options: [.sortedKeys, .prettyPrinted])
        return RemoteChart(revision: revision, text: String(decoding: raw, as: UTF8.self))
    }

    static func upload(_ piece: Piece, workID: String, expected: Int) throws -> Data {
        guard var map = try JSONSerialization.jsonObject(with: Data(piece.json().utf8)) as? [String: Any] else {
            throw RehearsalError("이 템포맵을 읽지 못했습니다.")
        }
        map["repertoireItemId"] = workID
        map["revision"] = expected
        return try JSONSerialization.data(withJSONObject: ["data":map, "expectedRevision":expected])
    }
}

struct CloudMutation: Identifiable {
    var id = UUID()
    let title: String
    let route: String
    let method: String
    var fields: [String: String] = [:]
    var consequence: String?
    var exits = false
}

@MainActor
final class CloudBook: ObservableObject {
    struct Path: Hashable {
        var group: String?
        var project: String?
        var work: String?
    }
    @Published var path = Path()
    @Published var groups: [RemoteGroup] = []
    @Published var members: [RemotePlayer] = []
    @Published var projects: [RemoteProject] = []
    @Published var works: [RemoteWork] = []
    @Published var group: RemoteGroup?
    @Published var project: RemoteProject?
    @Published var work: RemoteWork?
    @Published var chart: RemoteChart?
    @Published var lastSync: Date?
    @Published var loading = false
    @Published var saving = false
    @Published var fault: String?
    private var read = UUID()
    private let user: String
    private let identity: UUID
    let session: AppleSession

    init(_ session: AppleSession) {
        self.session = session
        user = session.account?.id ?? ""
        identity = session.generation
    }

    private var authorized: Bool {
        session.account?.id == user && session.generation == identity && !user.isEmpty
    }

    func go(_ next: Path) {
        read = UUID()
        loading = false
        chart = nil
        lastSync = nil
        group = nil
        work = nil
        project = nil
        fault = nil
        groups = []
        works = []
        members = []
        projects = []
        path = next
    }

    func back() {
        var next = path
        if next.work != nil { next.work = nil }
        else if next.project != nil { next.project = nil }
        else { next.group = nil }
        go(next)
    }

    private func get<T: Decodable>(_ route: String) async throws -> T {
        let payload = try await session.request("GET", route)
        return try JSONDecoder().decode(T.self, from: payload)
    }

    func sync() async {
        guard authorized, !saving, !loading else { return }
        let request = UUID()
        read = request
        let here = path
        loading = true
        defer { if read == request { loading = false } }
        do {
            if let id = here.group {
                let current: RemoteGroup = try await get("/groups/\(id)")
                guard request == read, authorized, current.id == id else { return }
                group = current
                if let projectID = here.project {
                    let item: RemoteProject = try await get("/projects/\(projectID)")
                    guard item.id == projectID, item.groupId == id else { throw CloudHTTPError(status: 403) }
                    guard request == read, authorized else { return }
                    project = item
                    if let workID = here.work {
                        let song: RemoteWork = try await get("/repertoire/\(workID)")
                        guard song.id == workID, song.projectId == projectID else { throw CloudHTTPError(status: 403) }
                        var selected = chart
                        if song.currentTempoMapRevision == 0 { selected = nil }
                        else if selected?.revision != song.currentTempoMapRevision {
                            let data = try await session.request("GET", "/repertoire/\(workID)/tempomap")
                            selected = try RemoteChart.parse(data, workID: workID)
                        }
                        guard request == read, authorized else { return }
                        work = song
                        chart = selected
                    } else {
                        let rows: [RemoteWork] = try await get("/projects/\(projectID)/repertoire")
                        guard request == read, authorized else { return }
                        works = rows
                    }
                } else {
                    let list: [RemoteProject] = try await get("/groups/\(id)/projects")
                    guard request == read, authorized else { return }
                    projects = list
                    let people: [RemotePlayer] = try await get("/groups/\(id)/members")
                    guard request == read, authorized else { return }
                    members = people
                }
            } else {
                let rows: [RemoteGroup] = try await get("/groups")
                guard request == read, authorized else { return }
                groups = rows
            }
            lastSync = Date()
            fault = nil
        } catch is CancellationError {
            return
        } catch {
            guard request == read, authorized else { return }
            if let e = error as? CloudHTTPError, [401,403,404].contains(e.status) {
                if path.group != nil { go(Path()) }
                else { groups = [] }
            }
            fault = error.localizedDescription
        }
    }

    func commit(_ edit: CloudMutation) async throws {
        guard authorized, !saving else { throw CancellationError() }
        saving = true
        read = UUID()
        loading = false
        let snapshot = path
        do {
            let body = edit.fields.isEmpty ? nil : try JSONEncoder().encode(edit.fields)
            _ = try await session.request(edit.method, edit.route, body: body)
        } catch {
            saving = false
            throw error
        }
        saving = false
        guard authorized, snapshot == path else { return }
        if edit.exits { back() }
        await sync()
    }

    func publish(_ song: Piece, for workID: String, expected: Int) async throws {
        guard authorized, !saving, workID == path.work, group?.manages == true else {
            throw RehearsalError("곡이나 편집 권한이 바뀌었습니다.")
        }
        saving = true
        read = UUID()
        loading = false
        defer { saving = false }
        let bytes = try RemoteChart.upload(song, workID: workID, expected: expected)
        do {
            let data = try await session.request("PUT", "/repertoire/\(workID)/tempomap", body: bytes)
            let confirmed = try RemoteChart.parse(data, workID: workID)
            guard authorized, path.work == workID else { throw CancellationError() }
            chart = confirmed
            lastSync = Date()
            fault = nil
        } catch let failure as CloudHTTPError where failure.status == 409 {
            fault = "다른 연주자가 먼저 저장했습니다. 내 편집 내용을 복사한 뒤 새로고침하세요."
            throw failure
        }
    }
}
