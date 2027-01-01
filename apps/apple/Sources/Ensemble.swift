import SwiftUI
import MultipeerConnectivity

struct ClockSamples {
    struct Sample {
        let roundTrip: Double
        let offset: Double
    }
    private(set) var samples: [Sample] = []
    var best: Sample? { samples.min { $0.roundTrip < $1.roundTrip } }

    mutating func observe(sent: Double, received: Double, replied: Double, now: Double) {
        let rtt = (now - sent) - (replied - received)
        guard sent <= now, received <= replied, rtt >= 0, rtt < 1 else { return }
        samples.append(Sample(roundTrip: rtt, offset: ((received - sent) + (replied - now)) / 2))
        if samples.count > 12 { samples.removeFirst() }
    }
}

struct EnsembleScore: Codable {
    let revision: UUID
    let title: String
    let meter: Meter
    let map: String?
    let start: Int
    let loop: PracticeRange?
    let countIn: Bool
    let speed: Int

    func plan() throws -> PlayPlan {
        guard meter.isValid, title.count <= 200, (25...200).contains(speed) else {
            throw RehearsalError("합주 설정을 확인하세요.")
        }
        guard let map else { return .continuous(meter) }
        guard map.utf8.count <= 512_000 else { throw RehearsalError("근거리 합주 템포맵은 512KB까지 지원합니다.") }
        return try ScoreClock.compile(map, start: start, loop: loop, countIn: countIn, speed: Double(speed) / 100)
    }
}

enum BandEvent: Codable {
    case score(EnsembleScore)
    case ping(Double)
    case pong(Double, Double, Double)
    case ready(UUID, Bool)
    case start(UUID, Int, Double)
    case stop(UUID, Int)
}

@MainActor
final class Ensemble: NSObject, ObservableObject {
    private static let service = "fmr-beat"
    enum Mode { case idle, browsing, joining, leading, playing }
    @Published private(set) var mode = Mode.idle
    @Published private(set) var myName = ""
    @Published private(set) var nearby: [MCPeerID] = []
    @Published private(set) var peers: [MCPeerID] = []
    @Published private(set) var ready: Set<MCPeerID> = []
    @Published private(set) var invitedBy: MCPeerID?
    @Published private(set) var score: EnsembleScore?
    @Published private(set) var clock = ClockSamples()
    @Published private(set) var armed = false
    @Published private(set) var prepared = false
    @Published private(set) var disconnected = false
    @Published var preparing = false
    weak var studio: Studio?
    private var host: MCPeerID?
    private var advertiser: MCNearbyServiceAdvertiser?
    private var browser: MCNearbyServiceBrowser?
    private var session: MCSession?
    private var invitation: ((Bool, MCSession?) -> Void)?
    private var approvedPeers: Set<MCPeerID> = []
    private var joinTimeout: Task<Void, Never>?
    private var sync: Task<Void, Never>?
    private var plan: PlayPlan?
    private var version = 0
    private var sentPing: Double?
    private var pending = UUID()

    var canStart: Bool {
        mode == .leading && !peers.isEmpty && peers.allSatisfy { ready.contains($0) } && prepared
    }
    var synchronized: Bool { clock.samples.count >= 3 && (clock.best?.roundTrip ?? 1) < 0.25 }

    private func open() -> MCPeerID {
        let name = "연주자 \(Int.random(in: 1000...9999))"
        myName = name
        let me = MCPeerID(displayName: name)
        let connection = MCSession(peer: me, securityIdentity: nil, encryptionPreference: .required)
        connection.delegate = self
        session = connection
        return me
    }

    func lead(piece: Bool) async {
        guard let studio, mode == .idle, !preparing else { return }
        let token = UUID()
        pending = token
        preparing = true
        defer { if token == pending { preparing = false } }
        do {
            let source = piece ? studio.piece : nil
            let snapshot = EnsembleScore(revision: UUID(),
                title: source?.title ?? "자유 연습 · \(studio.meter.bpm) BPM · \(studio.meter.signature)",
                meter: studio.meter, map: try source?.json(), start: studio.start,
                loop: studio.looping ? studio.range : nil, countIn: studio.countIn, speed: studio.speed)
            let timeline = try await Task.detached { try snapshot.plan() }.value
            guard token == pending else { return }
            studio.tuner.stop()
            studio.stop()
            studio.sharing = true
            score = snapshot
            plan = timeline
            prepared = true
            mode = .leading
            let agent = MCNearbyServiceAdvertiser(peer: open(), discoveryInfo: ["version": "1"], serviceType: Self.service)
            advertiser = agent
            agent.delegate = self
            agent.startAdvertisingPeer()
        } catch { studio.message = error.localizedDescription }
    }

    func browse() {
        guard mode == .idle && !preparing else { return }
        let scanner = MCNearbyServiceBrowser(peer: open(), serviceType: Self.service)
        browser = scanner
        scanner.delegate = self
        mode = .browsing
        scanner.startBrowsingForPeers()
    }

    func join(_ peer: MCPeerID) {
        guard let session, mode == .browsing, nearby.contains(peer) else { return }
        host = peer
        mode = .joining
        browser?.invitePeer(peer, to: session, withContext: nil, timeout: 25)
        joinTimeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(26))
            guard !Task.isCancelled, self?.mode == .joining else { return }
            self?.fail("연결 승인을 받지 못했습니다. 리더에게 번호를 확인해 주세요.")
        }
    }

    func accept(_ approved: Bool) {
        if approved, let guest = invitedBy { approvedPeers.insert(guest) }
        invitation?(approved, approved ? session : nil)
        invitation = nil
        invitedBy = nil
    }

    func setReady(_ value: Bool) {
        guard let score, prepared, synchronized, mode == .playing, !disconnected else { return }
        if send(.ready(score.revision, value)) { armed = value }
    }

    func start() {
        guard let score, let plan, let studio, canStart, studio.playing == nil else { return }
        version += 1
        let when = mediaTime() + 2.5
        studio.play(plan, title: score.title, anchor: when)
        guard studio.playing != nil else { return }
        if !send(.start(score.revision, version, when)) {
            stop()
        }
    }

    func stop() {
        guard mode == .leading, let score else { return }
        version += 1
        if !peers.isEmpty { send(.stop(score.revision, version)) }
        studio?.stop()
    }

    func leave() {
        if mode == .leading && studio?.playing != nil { stop() }
        if studio?.locked == true { studio?.stop() }
        studio?.sharing = false
        studio?.memberPlayback = false
        pending = UUID()
        preparing = false
        accept(false)
        approvedPeers.removeAll()
        sync?.cancel()
        joinTimeout?.cancel()
        advertiser?.stopAdvertisingPeer()
        browser?.stopBrowsingForPeers()
        session?.disconnect()
        advertiser = nil
        browser = nil
        session = nil
        host = nil
        mode = .idle
        score = nil
        plan = nil
        prepared = false
        armed = false
        disconnected = false
        version = 0
        clock = ClockSamples()
        nearby = []
        peers = []
        ready = []
    }

    private func fail(_ reason: String) {
        leave()
        studio?.message = reason
    }

    @discardableResult
    private func send(_ event: BandEvent, to targets: [MCPeerID]? = nil) -> Bool {
        guard let session else { return false }
        let recipients = targets ?? (host.map { [$0] } ?? peers)
        guard !recipients.isEmpty else { return false }
        do {
            try session.send(JSONEncoder().encode(event), toPeers: recipients, with: .reliable)
            return true
        } catch {
            studio?.message = "합주 메시지를 전달하지 못했습니다. 연결을 확인하세요."
            return false
        }
    }

    private func connected(_ peer: MCPeerID) {
        if mode == .leading, let score {
            guard approvedPeers.remove(peer) != nil, !peers.contains(peer) else { return }
            peers.append(peer)
            send(.score(score), to: [peer])
        } else if host == peer && mode == .joining {
            joinTimeout?.cancel()
            browser?.stopBrowsingForPeers()
            studio?.tuner.stop()
            studio?.stop()
            studio?.memberPlayback = true
            mode = .playing
            peers = [peer]
            sync = Task { [weak self] in
                while !Task.isCancelled {
                    let now = mediaTime()
                    self?.sentPing = now
                    self?.send(.ping(now))
                    try? await Task.sleep(for: self?.synchronized == true ? .seconds(3) : .milliseconds(280))
                }
            }
        }
    }

    private func lost(_ peer: MCPeerID) {
        approvedPeers.remove(peer)
        peers.removeAll { $0 == peer }
        ready.remove(peer)
        if host == peer {
            sync?.cancel()
            if mode == .joining { fail("합주 참여가 거절되었거나 연결이 끊겼습니다.") }
            else { disconnected = true; armed = false }
        }
    }

    private func receive(_ data: Data, from peer: MCPeerID, at now: Double) {
        guard peers.contains(peer), data.count <= (mode == .leading ? 1024 : 1_100_000),
              let event = try? JSONDecoder().decode(BandEvent.self, from: data) else { return }
        if mode == .leading {
            switch event {
            case .ping(let time):
                send(.pong(time, now, mediaTime()), to: [peer])
            case .ready(let id, let value) where id == score?.revision:
                if value { ready.insert(peer) } else { ready.remove(peer) }
            default: break
            }
            return
        }
        guard mode == .playing, host == peer, let studio else { return }
        switch event {
        case .score(let snapshot) where score == nil:
            score = snapshot
            Task {
                do {
                    let result = try await Task.detached { try snapshot.plan() }.value
                    guard score?.revision == snapshot.revision else { return }
                    plan = result
                    prepared = true
                } catch {
                    if score?.revision == snapshot.revision { fail(error.localizedDescription) }
                }
            }
        case .pong(let t0, let t1, let t2) where t0 == sentPing:
            sentPing = nil
            clock.observe(sent: t0, received: t1, replied: t2, now: now)
        case .start(let revision, let next, let when) where revision == score?.revision && next > version:
            guard armed, let sample = clock.best, let plan, let score else { return }
            version = next
            let target = when - sample.offset
            guard (0.15...5).contains(target - mediaTime()) else {
                setReady(false)
                studio.message = "시작 신호가 늦었습니다. 다음 연주에서 다시 준비하세요."
                return
            }
            studio.play(plan, title: score.title, anchor: target)
            if studio.playing == nil { setReady(false) }
        case .stop(let revision, let next) where revision == score?.revision && next > version:
            version = next
            studio.stop()
        default: break
        }
    }
}

extension Ensemble: MCSessionDelegate, MCNearbyServiceBrowserDelegate, MCNearbyServiceAdvertiserDelegate {
    nonisolated func session(_ session: MCSession, peer peerID: MCPeerID, didChange state: MCSessionState) {
        Task { @MainActor in
            guard self.session === session else { return }
            if state == .connected { connected(peerID) }
            if state == .notConnected { lost(peerID) }
        }
    }

    nonisolated func session(_ session: MCSession, didReceive data: Data, fromPeer peerID: MCPeerID) {
        let received = mediaTime()
        Task { @MainActor in
            guard self.session === session else { return }
            receive(data, from: peerID, at: received)
        }
    }

    nonisolated func session(_ session: MCSession, didReceive stream: InputStream, withName streamName: String,
                             fromPeer peerID: MCPeerID) { stream.close() }
    nonisolated func session(_ session: MCSession, didStartReceivingResourceWithName resourceName: String,
                             fromPeer peerID: MCPeerID, with progress: Progress) { progress.cancel() }
    nonisolated func session(_ session: MCSession, didFinishReceivingResourceWithName resourceName: String,
                             fromPeer peerID: MCPeerID, at localURL: URL?, withError error: Error?) {}

    nonisolated func advertiser(_ advertiser: MCNearbyServiceAdvertiser, didReceiveInvitationFromPeer peerID: MCPeerID,
                                withContext context: Data?, invitationHandler: @escaping (Bool, MCSession?) -> Void) {
        Task { @MainActor in
            guard self.advertiser === advertiser, mode == .leading, invitedBy == nil,
                  studio?.playing == nil, peers.count + approvedPeers.count < 7 else {
                invitationHandler(false, nil)
                return
            }
            invitedBy = peerID
            invitation = invitationHandler
            try? await Task.sleep(for: .seconds(23))
            if self.advertiser === advertiser && invitedBy == peerID { accept(false) }
        }
    }

    nonisolated func advertiser(_ advertiser: MCNearbyServiceAdvertiser, didNotStartAdvertisingPeer error: Error) {
        Task { @MainActor in
            if self.advertiser === advertiser { fail("합주를 열지 못했습니다. 로컬 네트워크 접근을 확인하세요.") }
        }
    }

    nonisolated func browser(_ browser: MCNearbyServiceBrowser, foundPeer peerID: MCPeerID,
                             withDiscoveryInfo info: [String: String]?) {
        Task { @MainActor in
            if self.browser === browser && info?["version"] == "1" && !nearby.contains(peerID) { nearby.append(peerID) }
        }
    }

    nonisolated func browser(_ browser: MCNearbyServiceBrowser, lostPeer peerID: MCPeerID) {
        Task { @MainActor in
            if self.browser === browser { nearby.removeAll { $0 == peerID } }
        }
    }

    nonisolated func browser(_ browser: MCNearbyServiceBrowser, didNotStartBrowsingForPeers error: Error) {
        Task { @MainActor in
            if self.browser === browser { fail("주변 합주를 찾을 수 없습니다. 로컬 네트워크 접근을 확인하세요.") }
        }
    }
}
