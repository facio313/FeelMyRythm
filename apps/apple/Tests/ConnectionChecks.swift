import Foundation

extension AppleChecks {
    static func testConnection() throws {
        for bad in ["https://bonifacio.work/", "https://bonifacio.work./", "https://sub.bonifacio.work/",
                    "http://dev.example.test/", "https://a:b@dev.example.test", "https://dev.example.test/path",
                    "https://dev.example.test/?x=1", "https://dev.example.test/#screen"] {
            try rejects("untrusted local server") { _ = try AppleSession.localOrigin(bad) }
        }
        try check(try AppleSession.localOrigin("http://127.0.0.1:8000").port == 8000, "loopback port")
        try check(try AppleSession.localOrigin("https://dev.example.test").scheme == "https", "separate HTTPS host")
        let raw = try RemoteChart.upload(Piece(title: "Practice"), workID: "part", expected: 5)
        let data = try JSONSerialization.jsonObject(with: raw) as? [String: Any]
        let map = data?["data"] as? [String: Any]
        try check(data?["expectedRevision"] as? Int == 5 && map?["repertoireItemId"] as? String == "part" &&
                  map?["revision"] as? Int == 5, "publish binds selected work and expected revision")
        let response = try JSONSerialization.data(withJSONObject: ["repertoireId":"part", "revision":5,
                                                                    "data":map ?? [:]])
        let chart = try RemoteChart.parse(response, workID: "part")
        try check(try ScoreClock.compile(chart.text).total == 8, "confirmed chart is playable")
        try rejects("chart from a different work") { _ = try RemoteChart.parse(response, workID: "other") }
        let different = try JSONSerialization.data(withJSONObject: ["repertoireId":"part","revision":6,
                                                                    "data":map ?? [:]])
        try rejects("response with stale embedded map") { _ = try RemoteChart.parse(different, workID: "part") }
        let editor = RemoteGroup(id:"g", name:"Team", description:"", myRole:"leader")
        let player = RemoteGroup(id:"g", name:"Team", description:"", myRole:"member")
        try check(editor.manages && !editor.owner && !player.manages, "roles before server check")
    }
}
