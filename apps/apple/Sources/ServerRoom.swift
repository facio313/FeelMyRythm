import SwiftUI
import AVFoundation
import Combine
#if os(macOS)
import CoreAudio
#endif

@MainActor
final class ServerRoom: ObservableObject {
    weak var studio: Studio?
    weak var session: AppleSession?
    weak var nearby: Ensemble?

    @Published private(set) var active = false
    @Published private(set) var info: RoomInfo?
    @Published private(set) var joined = false
    @Published private(set) var roster: [RoomMember] = []
    @Published private(set) var transport: RoomTransport?
    @Published private(set) var clock = RoomClock()
    @Published private(set) var notice: String?
    @Published private(set) var newerRevision: Int?
    @Published private(set) var pendingReady: String?
    @Published private(set) var pendingTransport: String?
    @Published var measure = 1
    @Published var pass = 1
    @Published var countIn = true

    private var lifetime = UUID()
    private var generation: UUID?
    private var accountChanges: AnyCancellable?
    private var userID: String?
    private var timeline: RoomTimeline?
    private var socket: AppleWireSocket?
    private var connection: Task<Void, Never>?
    private var probes: Task<Void, Never>?
    private var watchdog: Task<Void, Never>?
    private var retryProbe: Task<Void, Never>?
    private var pings: [Int: (time: Double, retry: Bool)] = [:]
    private var lastPing: Int?
    private var resumeID: String?
    private var rosterVersion: Int?
    private var stopReceipts = false
    private var outputReports = false
    private var synchronizedTransport = false
    private var wantsAudio = false
    private var requestedReady = false
    private var scheduledVersion: Int?
    private var endedVersion: Int?
    private var creation: (generation: UUID, repertoire: String, revision: Int, request: String)?

    var me: RoomMember? { roster.first { $0.userId == userID } }
    var controls: Bool { me?.role.controls == true }
    var ready: Bool { me?.ready == true && wantsAudio }
    var canAct: Bool {
        joined && synchronizedTransport && me != nil && clock.offset != nil && pendingReady == nil && pendingTransport == nil
    }
    var running: Bool { transport?.running == true }
    var canStop: Bool { controls && joined && synchronizedTransport && running && pendingTransport == nil }
    var measures: Int { timeline?.total ?? 1 }
    var passes: Int { timeline?.passes(measure) ?? 0 }
    var inviteURL: URL? {
        guard let session, let info else { return nil }
        return session.appBaseURL.appendingPathComponent("session").appendingPathComponent(info.roomId)
    }
    var stoppedVersion: Int? { stopReceipts && transport?.status == .stopped ? transport?.version : nil }

    private var authorized: Bool {
        active && session?.generation == generation && userID != nil && session?.account?.id == userID
    }

    func create(repertoireID: String, revision: Int) async {
        guard revision > 0, RoomInfo.validRepertoireID(repertoireID) else {
            studio?.message = "서버에 저장된 템포맵 버전을 선택하세요."
            return
        }
        await enter(creationFor: repertoireID, revision: revision)
    }

    func join(roomID: String) async {
        guard let session else { return }
        do {
            let id = try RoomInfo.invitation(roomID, base: session.appBaseURL)
            await enter(invitation: id)
        } catch { studio?.message = error.localizedDescription }
    }

    private func enter(invitation: String? = nil, creationFor repertoire: String? = nil, revision: Int? = nil) async {
        guard let studio, let session, let account = session.account else {
            self.studio?.message = "온라인 합주에 참여하려면 먼저 로그인하세요."
            return
        }
        if active {
            studio.space = .band
            if invitation == nil || invitation != info?.roomId { studio.message = "현재 합주방에서 나간 뒤 다른 방에 참여하세요." }
            return
        }
        guard !studio.locked, nearby?.preparing != true, nearby == nil || nearby?.mode == .idle else {
            studio.message = "근거리 합주를 종료한 뒤 온라인 합주에 참여하세요."
            return
        }
        let key = UUID()
        lifetime = key
        generation = session.generation
        userID = account.id
        active = true
        // Sign-out must release the local audio queue even when the socket is quiet or offline.
        accountChanges = session.$generation.dropFirst().sink { [weak self] _ in self?.leave() }
        studio.tuner.stop()
        studio.stop()
        studio.memberPlayback = true
        studio.space = .band
        do {
            let bytes: Data
            if let invitation {
                bytes = try await session.request("GET", "/rooms/\(invitation)")
            } else if let repertoire, let revision {
                // A retry after an ambiguous network result must open the same room.
                if creation?.generation != generation || creation?.repertoire != repertoire || creation?.revision != revision {
                    creation = (session.generation, repertoire, revision, UUID().uuidString.lowercased())
                }
                guard let creation else { throw RehearsalError("합주방 생성 요청을 준비하지 못했습니다.") }
                let body = try JSONSerialization.data(withJSONObject: [
                    "requestId": creation.request, "repertoireId": repertoire, "tempoMapRevision": revision
                ])
                bytes = try await session.request("POST", "/rooms", body: body)
            } else { throw RehearsalError("방 코드 또는 곡을 선택하세요.") }
            guard key == lifetime, authorized else { throw CancellationError() }
            let room = try JSONDecoder().decode(RoomInfo.self, from: bytes)
            guard UUID(uuidString: room.roomId) != nil, RoomInfo.validRepertoireID(room.repertoireId),
                  room.tempoMapRevision > 0, invitation == nil || invitation == room.roomId,
                  repertoire == nil || (repertoire == room.repertoireId && revision == room.tempoMapRevision)
            else { throw RehearsalError("서버가 알려 준 방, 곡 또는 버전이 요청과 일치하지 않습니다.") }
            let route = "/repertoire/\(room.repertoireId)/tempomap/revisions/\(room.tempoMapRevision)"
            let data = try await session.request("GET", route)
            guard key == lifetime, authorized else { throw CancellationError() }
            let score = try await Task.detached { try RoomTimeline(response: data, room: room) }.value
            guard key == lifetime, authorized, !Task.isCancelled else { throw CancellationError() }
            timeline = score
            info = room
            creation = nil
            connection = Task { [weak self] in await self?.run(key: key, room: room) }
        } catch {
            guard key == lifetime else { return }
            if !authorized || error is CancellationError { leave(); return }
            switch (error as? CloudHTTPError)?.status {
            case 401, 403: fail("현재 계정으로 참가할 수 없습니다. 그룹 초대와 로그인 계정을 확인하세요.")
            case 404: fail("방이 만료되었거나 곡의 해당 버전을 찾을 수 없습니다. 새 초대를 요청하세요.")
            case 409: creation = nil; fail("방을 열 수 없습니다. 곡의 저장된 버전을 확인한 뒤 다시 시도하세요.")
            default: fail(error is DecodingError ? "합주방 정보를 읽을 수 없습니다." : error.localizedDescription)
            }
        }
    }

    func leave() {
        guard active else { return }
        lifetime = UUID()
        active = false
        accountChanges = nil
        connection?.cancel()
        connection = nil
        disconnect()
        studio?.stop()
        studio?.memberPlayback = false
        studio?.sharing = false
        info = nil
        timeline = nil
        transport = nil
        userID = nil
        generation = nil
        resumeID = nil
        notice = nil
        newerRevision = nil
        scheduledVersion = nil
        endedVersion = nil
        wantsAudio = false
        measure = 1
        pass = 1
        countIn = true
    }

    private func fail(_ reason: String) {
        leave()
        studio?.message = reason
    }

    // Retain the running audio and last transport across network loss. A new socket must
    // authenticate, re-estimate its clock and confirm the transport before accepting controls.
    private func disconnect() {
        probes?.cancel()
        retryProbe?.cancel()
        watchdog?.cancel()
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        joined = false
        synchronizedTransport = false
        roster = []
        rosterVersion = nil
        pendingReady = nil
        pendingTransport = nil
        clock = RoomClock()
        pings = [:]
        lastPing = nil
        stopReceipts = false
        outputReports = false
    }

    private struct Closed: Error { let code: Int }

    private func run(key: UUID, room: RoomInfo) async {
        guard let session else { leave(); return }
        var attemptedRefresh = false
        var delay = 0.5
        while key == lifetime && !Task.isCancelled {
            guard authorized else { leave(); return }
            do {
                let (task, token) = try await session.webSocket("/ws/rooms/\(room.roomId)?clock=4")
                guard key == lifetime, authorized else { task.cancel(); throw CancellationError() }
                socket = task
                task.resume()
                watch(seconds: 15)
                var hello: [String: Any] = ["roomId": room.roomId, "accessToken": token, "bluetooth": Self.bluetooth]
                if let resumeID { hello["resumeId"] = resumeID }
                try await task.send(Self.packet("JOIN_ROOM", hello))
                while !Task.isCancelled {
                    let frame = try await task.receive()
                    let now = mediaTime()
                    guard key == lifetime, authorized, socket === task else { throw CancellationError() }
                    let data: Data
                    switch frame {
                    case .string(let text): data = Data(text.utf8)
                    case .data(let bytes): data = bytes
                    @unknown default: throw Closed(code: 4400)
                    }
                    let message = try JSONDecoder().decode(RoomMessage.self, from: data)
                    try receive(message, at: now, room: room)
                    if joined { attemptedRefresh = false; delay = 0.5 }
                }
            } catch {
                guard key == lifetime, !Task.isCancelled else { return }
                let status = (error as? CloudHTTPError)?.status
                let code = (error as? Closed)?.code ?? status.map { 4000 + $0 } ?? socket?.closeCode.rawValue ?? 0
                disconnect()
                guard authorized else { leave(); return }
                if let problem = error as? RehearsalError { fail(problem.localizedDescription); return }
                if error is DecodingError { fail("합주 서버의 메시지를 읽을 수 없습니다."); return }
                switch code {
                case 4000: fail("다른 기기나 탭에서 이 계정으로 합주방에 참여했습니다."); return
                case 4400, 1002, 1003: fail("합주방 연결 요청을 확인할 수 없습니다."); return
                case 4403: fail("이 그룹에 참가할 권한이 없습니다."); return
                case 4404: fail("방이 만료되었거나 더 이상 존재하지 않습니다."); return
                case 4401:
                    guard !attemptedRefresh else { fail("합주 인증이 만료되었습니다. 다시 로그인하세요."); return }
                    attemptedRefresh = true
                    notice = "로그인 정보를 갱신하고 있습니다."
                    do {
                        try await session.refresh()
                        continue
                    } catch {
                        guard key == lifetime else { return }
                        if !authorized || (error as? CloudHTTPError)?.status == 401 ||
                            (error as? CloudHTTPError)?.status == 403 {
                            fail("로그인이 만료되었습니다. 다시 로그인하세요.")
                            return
                        }
                        attemptedRefresh = false
                    }
                default:
                    if let error = error as? CloudHTTPError, (400..<500).contains(error.status) {
                        fail(error.localizedDescription)
                        return
                    }
                }
                notice = "연결이 끊겨 다시 연결하고 있습니다. 나가면 이 기기의 연주가 멈춥니다."
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                delay = min(10, delay * 2)
            }
        }
    }

    private func watch(seconds: Int) {
        watchdog?.cancel()
        watchdog = Task { [weak self, weak socket] in
            do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
            guard let self, let socket, self.socket === socket else { return }
            socket.cancel(with: .goingAway, reason: nil)
        }
    }

    private static func packet(_ type: String, _ payload: [String: Any],
                               id: String = UUID().uuidString) throws -> URLSessionWebSocketTask.Message {
        let data = try JSONSerialization.data(withJSONObject: ["type": type, "requestId": id, "payload": payload])
        return .string(String(decoding: data, as: UTF8.self))
    }

    private func send(_ type: String, _ payload: [String: Any], id: String = UUID().uuidString) {
        guard authorized, joined, let socket else { return }
        do {
            let message = try Self.packet(type, payload, id: id)
            socket.send(message) { [weak socket] error in
                if error != nil { Task { @MainActor in socket?.cancel() } }
            }
        } catch { fail("합주 메시지를 준비할 수 없습니다.") }
    }

    private func receive(_ message: RoomMessage, at now: Double, room: RoomInfo) throws {
        let id = message.requestId
        switch message.payload {
        case .joined(let hello):
            guard !joined, hello.userId == userID else { throw Closed(code: 4403) }
            resumeID = hello.resumeId
            stopReceipts = hello.stopReceipts == true
            outputReports = hello.outputReports == true
            joined = true
            notice = nil
            watch(seconds: 20)
            probe()
        case .pong(let pong):
            guard joined, let ping = pings.removeValue(forKey: pong.t0),
                  !ping.retry || pong.t0 == lastPing else { return }
            let initial = clock.offset == nil
            guard clock.observe(sent: ping.time, receivedNs: pong.serverReceiveTimeNs,
                                repliedNs: pong.serverSendTimeNs, now: now, retry: ping.retry) else { return }
            watch(seconds: 32)
            guard clock.offset != nil else { return }
            if initial && wantsAudio { setReady(true) }
            if clock.deferred && !ping.retry && lastPing == pong.t0 {
                retryProbe?.cancel()
                retryProbe = Task { [weak self] in
                    do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
                    if self?.lastPing == pong.t0 { self?.ping(retry: true) }
                }
            }
            reportLatency()
            reconcile()
        case .roster(let update):
            guard joined else { return }
            let acknowledged = id != nil && id == pendingReady
            if acknowledged {
                pendingReady = nil
                wantsAudio = requestedReady
            }
            if rosterVersion == nil || (update.version ?? -1) > (rosterVersion ?? -1) {
                guard Set(update.members.map(\.id)).count == update.members.count else { throw Closed(code: 4400) }
                rosterVersion = update.version
                roster = update.members
                if controls { studio?.sharing = true; studio?.memberPlayback = false }
                else { studio?.memberPlayback = true; studio?.sharing = false }
            }
            reconcile()
        case .transport(let update):
            guard joined, try update.accept(in: room, after: transport) else { return }
            let changed = update.version != transport?.version
            if changed {
                studio?.stop()
                scheduledVersion = nil
                endedVersion = nil
                notice = nil
            }
            transport = update
            synchronizedTransport = true
            if id != nil && id == pendingTransport { pendingTransport = nil }
            if changed && update.status == .stopped { reportLatency() }
            reconcile()
        case .revision(let update):
            if update.repertoireId == room.repertoireId, update.revision > room.tempoMapRevision {
                newerRevision = max(newerRevision ?? 0, update.revision)
            }
        case .failure(let error):
            if id != nil && id == pendingReady { pendingReady = nil }
            if id != nil && id == pendingTransport { pendingTransport = nil }
            switch error.code {
            case "UNAUTHORIZED": throw Closed(code: 4401)
            case "MEMBERSHIP_ENDED": throw Closed(code: 4403)
            case "ROOM_NOT_FOUND": throw Closed(code: 4404)
            case "STALE_TRANSPORT": notice = "다른 진행자가 연주 상태를 바꿨습니다. 현재 상태를 확인하세요."
            case "INVALID_ANCHOR": notice = "시작 마디와 반복 차수를 확인하세요."
            case "ROOM_BUSY": notice = "서버에서 다른 요청을 처리 중입니다. 잠시 뒤 다시 시도하세요."
            case "FORBIDDEN": notice = "그룹의 소유자와 리더만 연주를 진행할 수 있습니다."
            default:
                if !joined { throw Closed(code: 4400) }
                notice = "서버가 요청을 처리하지 못했습니다. 합주 상태를 확인하세요."
            }
        case .unknown: break
        }
    }

    private func probe() {
        probes = Task { [weak self] in
            while !Task.isCancelled, self?.joined == true {
                guard self?.authorized == true else { self?.leave(); return }
                let count = self?.clock.offset == nil ? RoomClock.burstSize : 1
                do {
                    for n in 0..<count {
                        if n != 0 { try await Task.sleep(for: .milliseconds(80)) }
                        if n > 0 && self?.clock.offset != nil { break }
                        self?.ping(retry: false)
                    }
                    try await Task.sleep(for: .seconds(10))
                } catch { return }
            }
        }
    }

    private func ping(retry: Bool) {
        let now = mediaTime()
        let key = Int((now * 1000).rounded())
        pings = pings.filter { now - $0.value.time <= 120 }
        pings[key] = (now, retry)
        lastPing = key
        send("PING", ["t0": key])
    }

    private func reportLatency() {
        guard let rtt = clock.roundTrip else { return }
        var payload: [String: Any] = ["rttMs": rtt * 1000]
        if outputReports { payload["bluetooth"] = Self.bluetooth }
        if synchronizedTransport, let stoppedVersion { payload["stoppedVersion"] = stoppedVersion }
        send("REPORT_RTT", payload)
    }

    private static var bluetooth: Bool {
        #if os(iOS)
        return AVAudioSession.sharedInstance().currentRoute.outputs.contains {
            [.bluetoothA2DP, .bluetoothHFP, .bluetoothLE].contains($0.portType)
        }
        #else
        func property(_ object: AudioObjectID, _ property: AudioObjectPropertySelector) -> UInt32? {
            var address = AudioObjectPropertyAddress(mSelector: property, mScope: kAudioObjectPropertyScopeGlobal,
                                                     mElement: kAudioObjectPropertyElementMain)
            var result: UInt32 = 0
            var size = UInt32(MemoryLayout<UInt32>.size)
            guard AudioObjectGetPropertyData(object, &address, 0, nil, &size, &result) == noErr else { return nil }
            return result
        }
        guard let output = property(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice),
              let type = property(output, kAudioDevicePropertyTransportType) else { return false }
        return type == kAudioDeviceTransportTypeBluetooth || type == kAudioDeviceTransportTypeBluetoothLE
        #endif
    }

    func setReady(_ ready: Bool) {
        guard authorized, joined, clock.offset != nil, pendingReady == nil else { return }
        if !ready {
            wantsAudio = false
            scheduledVersion = nil
            studio?.stop()
        }
        requestedReady = ready
        command("READY", ["ready": ready])
    }

    func startOrSeek() {
        guard authorized, canAct, controls, let timeline, let transport else { return }
        let target = RoomAnchor(measure: measure, pass: pass)
        let intro = running ? transport.countIn : countIn
        do {
            let duration = try timeline.durationMs(target, countIn: intro)
            var payload: [String: Any] = ["measure": measure, "pass": pass, "expectedVersion": transport.version,
                                          "durationMs": duration]
            if !running { payload["countIn"] = intro }
            command(running ? "CMD_SEEK" : "CMD_START", payload)
            if !ready { setReady(true) }
        } catch { notice = error.localizedDescription }
    }

    func stop() {
        guard authorized, canStop, let transport else { return }
        command("CMD_STOP", ["expectedVersion": transport.version])
    }

    private func command(_ type: String, _ payload: [String: Any]) {
        let id = UUID().uuidString
        if type == "READY" { pendingReady = id } else { pendingTransport = id }
        notice = nil
        send(type, payload, id: id)
        Task { [weak self] in
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
            guard let self, self.pendingReady == id || self.pendingTransport == id else { return }
            if self.pendingReady == id { self.pendingReady = nil } else { self.pendingTransport = nil }
            self.notice = "5초 동안 서버 확인을 받지 못했습니다. 명단과 연주 상태를 확인하고 다시 시도하세요."
        }
    }

    private func reconcile() {
        guard authorized, joined, synchronizedTransport, let transport, transport.running,
              let anchor = transport.anchor, let serverTime = transport.serverStartTimeNs,
              let studio, let timeline, let info, let offset = clock.offset else { return }
        if endedVersion == transport.version {
            if canStop { stop() }
            return
        }
        guard ready, scheduledVersion != transport.version else { return }
        scheduledVersion = transport.version
        do {
            guard let schedule = try timeline.schedule(anchor, countIn: transport.countIn,
                                                        startTime: Double(serverTime) / 1e9 - offset,
                                                        earliest: mediaTime() + 0.12) else {
                notice = "합류할 마디가 남아 있지 않습니다. 다음 연주를 기다리세요."
                return
            }
            let key = lifetime
            studio.play(schedule.plan, title: info.repertoireTitle ?? "온라인 합주", anchor: schedule.hostTime) {
                [weak self] error in
                guard let self, self.lifetime == key, self.scheduledVersion == transport.version else { return }
                if error == nil {
                    self.endedVersion = transport.version
                    self.reconcile()
                } else { self.audioFailed() }
            }
            if studio.playing == nil { audioFailed() }
        } catch {
            audioFailed()
            notice = error.localizedDescription
        }
    }

    private func audioFailed() {
        wantsAudio = false
        scheduledVersion = nil
        if joined { setReady(false) }
    }
}
