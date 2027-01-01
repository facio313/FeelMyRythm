import Foundation

struct RoomInfo: Decodable {
    let roomId: String
    let repertoireId: String
    let tempoMapRevision: Int
    let groupName: String?
    let projectName: String?
    let repertoireTitle: String?
    let leadTimeMs: Int

    static func validRepertoireID(_ id: String) -> Bool {
        // Older repertoire rows can predate UUIDs. Only accept a single path component.
        (1...36).contains(id.utf8.count) && id.allSatisfy {
            $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_")
        }
    }

    static func invitation(_ input: String, base: URL) throws -> String {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if let id = UUID(uuidString: trimmed) { return id.uuidString.lowercased() }
        guard let url = URL(string: trimmed), let id = UUID(uuidString: url.lastPathComponent),
              url.scheme == base.scheme, url.host == base.host, url.port == base.port,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path == base.appendingPathComponent("session").appendingPathComponent(url.lastPathComponent).path else {
            throw RehearsalError("현재 서버의 합주 초대 주소 또는 방 코드를 입력하세요.")
        }
        return id.uuidString.lowercased()
    }
}

enum RoomRole: String, Decodable {
    case owner, leader, member
    var controls: Bool { self == .owner || self == .leader }
    var title: String {
        switch self {
        case .owner: "소유자"
        case .leader: "리더"
        case .member: "단원"
        }
    }
}

struct RoomMember: Decodable, Identifiable {
    let userId: String
    let displayName: String
    let role: RoomRole
    let ready: Bool
    let rttMs: Double?
    let stoppedVersion: Int?
    let bluetooth: Bool
    let calibrated: Bool
    var id: String { userId }
}

struct RoomTransport: Decodable {
    enum Status: String, Decodable { case idle, armed, playing, stopped }
    let roomId: String
    let repertoireId: String
    let tempoMapRevision: Int
    let status: Status
    let version: Int
    let anchor: RoomAnchor?
    let serverStartTimeNs: Int64?
    let countIn: Bool
    var running: Bool { status == .armed || status == .playing }

    func accept(in room: RoomInfo, after previous: RoomTransport?) throws -> Bool {
        guard roomId == room.roomId, repertoireId == room.repertoireId,
              tempoMapRevision == room.tempoMapRevision, version >= 0,
              !running || ((serverStartTimeNs ?? 0) > 0 && (anchor?.measure ?? 0) > 0 && (anchor?.pass ?? 0) > 0)
        else { throw RehearsalError("서버의 연주 상태가 합주방 또는 고정된 템포맵과 일치하지 않습니다.") }
        guard let previous else { return true }
        if version != previous.version { return version > previous.version }
        // The server derives armed → playing from the clock without advancing the command version.
        return (status == previous.status || (previous.status == .armed && status == .playing)) &&
            serverStartTimeNs == previous.serverStartTimeNs && anchor == previous.anchor && countIn == previous.countIn
    }
}

struct RoomMessage: Decodable {
    struct Joined: Decodable {
        let userId: String
        let resumeId: String?
        let stopReceipts: Bool?
        let outputReports: Bool?
    }
    struct Roster: Decodable {
        let members: [RoomMember]
        let version: Int?
    }
    struct Pong: Decodable {
        let t0: Int
        let serverReceiveTimeNs: Int64
        let serverSendTimeNs: Int64?
    }
    struct Revision: Decodable {
        let repertoireId: String
        let revision: Int
    }
    struct Failure: Decodable { let code: String }

    enum Payload {
        case joined(Joined), roster(Roster), pong(Pong), transport(RoomTransport)
        case revision(Revision), failure(Failure), unknown
    }
    let requestId: String?
    let payload: Payload
    private enum Keys: CodingKey { case type, requestId, payload }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: Keys.self)
        requestId = try fields.decodeIfPresent(String.self, forKey: .requestId)
        let value = try fields.superDecoder(forKey: .payload)
        switch try fields.decode(String.self, forKey: .type) {
        case "JOINED": payload = .joined(try Joined(from: value))
        case "ROOM_ROSTER": payload = .roster(try Roster(from: value))
        case "PONG": payload = .pong(try Pong(from: value))
        case "TRANSPORT": payload = .transport(try RoomTransport(from: value))
        case "TEMPOMAP_UPDATED": payload = .revision(try Revision(from: value))
        case "ERROR": payload = .failure(try Failure(from: value))
        default: payload = .unknown
        }
    }
}
