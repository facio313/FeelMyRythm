import Foundation

extension AppleChecks {
    static func testServerRoom() throws {
        let song = Piece(title: "Ensemble", sections: [SectionDraft(measures: 4, meter: Meter(bpm: 120))], countMeasures: 2)
        let id = UUID().uuidString.lowercased()
        let room = RoomInfo(roomId: id, repertoireId: song.id.uuidString, tempoMapRevision: 1, groupName: nil,
                            projectName: nil, repertoireTitle: song.title, leadTimeMs: 3000)
        let base = URL(string: "https://example.test/feelmyrythm/")!
        let invitation = base.appendingPathComponent("session").appendingPathComponent(id)
        try check(try RoomInfo.invitation(invitation.absoluteString, base: base) == id, "room invitation")
        try check(try RoomInfo.invitation(id.uppercased(), base: base) == id, "room code")
        try rejects("invitation from a different server") {
            _ = try RoomInfo.invitation("https://other.test/feelmyrythm/session/\(id)", base: base)
        }
        try rejects("invalid room path") { _ = try RoomInfo.invitation("../\(id)", base: base) }
        try check(RoomInfo.validRepertoireID("legacy-score_2") && !RoomInfo.validRepertoireID("score/other") &&
                  !RoomInfo.validRepertoireID("key%2Fother"), "repertoire path is a single component")

        var map = try JSONSerialization.jsonObject(with: Data(song.json().utf8)) as! [String: Any]
        map["jumps"] = [["type": "repeat", "startMeasure": 1, "endMeasure": 2, "times": 2]]
        func timeline(revision: Int) throws -> RoomTimeline {
            let bytes = try JSONSerialization.data(withJSONObject: [
                "repertoireId": song.id.uuidString, "revision": revision, "data": map
            ])
            return try RoomTimeline(response: bytes, room: room)
        }
        try rejects("wrong revision envelope") { _ = try timeline(revision: 2) }
        let score = try timeline(revision: 1)
        map["revision"] = 2
        try rejects("wrong embedded map revision") { _ = try timeline(revision: 1) }
        let anchor = RoomAnchor(measure: 2, pass: 2)
        try check(score.passes(2) == 2 && score.passes(3) == 1, "room repeat selection")
        try check(try score.durationMs(anchor, countIn: true) == 10_000, "command duration from repeat pass")
        try rejects("missing repeat pass") {
            _ = try score.durationMs(RoomAnchor(measure: 3, pass: 2), countIn: false)
        }
        let onTime = try score.schedule(anchor, countIn: true, startTime: 100, earliest: 99)
        try check(onTime?.hostTime == 100 && onTime?.plan.pulses.first?.kind == 4 &&
                  onTime?.plan.pulses[8].pass == 2 && onTime?.plan.pulses[8].time == 4, "intro then selected visit")
        let inIntro = try score.schedule(anchor, countIn: true, startTime: 100, earliest: 101)
        try check(inIntro?.hostTime == 104 && inIntro?.plan.duration == 6, "drop partial intro")
        let late = try score.schedule(anchor, countIn: true, startTime: 100, earliest: 104.1)
        try check(late?.hostTime == 106 && late?.plan.pulses.first?.measure == 3 && late?.plan.duration == 4,
                  "late join preserves scheduled finish")
        try check(try score.schedule(anchor, countIn: true, startTime: 100, earliest: 108.01) == nil,
                  "late join after last boundary")

        var clock = RoomClock()
        try check(!clock.observe(sent: 3, receivedNs: 10_000_000_000, repliedNs: 11_000_000_000, now: 3.1),
                  "discard impossible processing interval")
        for n in 0..<RoomClock.burstSize {
            let sent = Double(10 + n)
            let receive = Int64(15 + n) * 1_000_000_000 + 5_000_000
            let valid = clock.observe(sent: sent, receivedNs: receive, repliedNs: receive + 2_000_000,
                                      now: sent + (n == 3 ? 0.012 : 0.022))
            try check(valid && (n == RoomClock.burstSize - 1 || clock.offset == nil), "initial clock burst")
        }
        try check(abs((clock.offset ?? 0) - 5) < 1e-7 && abs((clock.roundTrip ?? 0) - 0.01) < 1e-7,
                  "minimum network round trip excludes server work")
        try check(clock.observe(sent: 20, receivedNs: 25_005_000_000, repliedNs: nil, now: 20.5) &&
                  clock.deferred && abs((clock.offset ?? 0) - 5) < 1e-7, "outlier retained for status only")
        try check(clock.observe(sent: 21, receivedNs: 26_015_000_000, repliedNs: nil, now: 21.01, retry: true) &&
                  !clock.deferred && abs((clock.offset ?? 0) - 5.002) < 1e-7, "gradual correction after retry")

        func state(_ status: RoomTransport.Status, _ version: Int, revision: Int = 1) -> RoomTransport {
            RoomTransport(roomId: id, repertoireId: room.repertoireId, tempoMapRevision: revision, status: status,
                          version: version, anchor: anchor, serverStartTimeNs: 1_800_000_000_123_456_789, countIn: true)
        }
        try check(try state(.playing, 1).accept(in: room, after: state(.armed, 1)), "clock transition")
        try check(try !state(.armed, 1).accept(in: room, after: state(.playing, 1)), "ignore old arm")
        try check(try !state(.playing, 1).accept(in: room, after: state(.stopped, 2)), "ignore old play")
        try rejects("transport on another revision") {
            _ = try state(.playing, 3, revision: 2).accept(in: room, after: state(.stopped, 2))
        }
        let json = """
        {"type":"PONG","requestId":"probe","payload":{"t0":123,"serverReceiveTimeNs":1800000000123456789,
        "serverSendTimeNs":1800000000123456799}}
        """
        let message = try JSONDecoder().decode(RoomMessage.self, from: Data(json.utf8))
        guard case .pong(let sample) = message.payload else { throw RehearsalError("FAIL clock envelope") }
        try check(message.requestId == "probe" && sample.serverReceiveTimeNs == 1_800_000_000_123_456_789 &&
                  sample.serverSendTimeNs == 1_800_000_000_123_456_799, "integer nanoseconds survive wire decode")
    }
}
