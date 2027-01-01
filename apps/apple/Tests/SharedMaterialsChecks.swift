import Foundation

extension AppleChecks {
    static func testSharedMaterials() throws {
        let snapshot = try JSONDecoder().decode(MaterialSettings.self, from: Data("""
        {"score":{"id":"cello","repertoireId":"song","kind":"part","instrument":"Cello",
          "filename":"Cello.pdf","contentType":"application/pdf","sizeBytes":3,"uploadStatus":"ready"},
         "measureMap":{"scoreId":"cello","revision":8,"measureNumberOffset":2,"regions":[
           {"page":2,"measureNumber":5,"layout":"fixed-960","rect":{"x":0.25,"y":0.5,"w":0.5,"h":0.25},
            "noteColumns":[{"x":0.25,"quarters":0}]}]}}
        """.utf8))
        try snapshot.validate("song", id: "cello")
        try rejects("unrelated score") { try snapshot.validate("other", id: "cello") }
        let metadata = try JSONEncoder().encode(MaterialSettings.Edit(snapshot))
        let encoded = try JSONSerialization.jsonObject(with: metadata) as? [String: Any]
        let regions = encoded?["regions"] as? [[String: Any]]
        try check(encoded?["expectedMeasureMapRevision"] as? Int == 8 &&
                  regions?.first?["layout"] as? String == "fixed-960" && regions?.first?["noteColumns"] != nil,
                  "metadata edit preserves revision and engraving")

        let memo = try JSONDecoder().decode(MaterialMark.self, from: Data("""
        {"id":"a","scoreId":"violin","authorId":"leader","scope":"project","revision":2,"data":{
           "kind":"text","page":1,"measureNumber":7,"payload":{"x":0,"y":0,"text":"cue","anchorType":"measure"}}}
        """.utf8))
        let cue = memo.projected(in: snapshot, page: 2)
        try check(cue?.payload.x == 0.5 && cue?.payload.y == 0.625 && memo.projected(in: snapshot, page: 1) == nil,
                  "project shared cue by canonical bar and page")
        let stroke = try JSONDecoder().decode(MaterialMark.self, from: Data("""
        {"id":"b","scoreId":"cello","authorId":"cellist","scope":"private","revision":4,"data":{
           "kind":"pen","page":1,"payload":{"points":[{"x":0,"y":0.1},{"x":1,"y":0.4}]}}}
        """.utf8))
        try check(stroke.visible(to: "cellist") && !stroke.visible(to: "leader") &&
                  stroke.projected(in: snapshot, page: 1)?.payload.points?.count == 2 &&
                  stroke.projected(in: snapshot, page: 2) == nil, "private ink belongs to its author and page")

        let todo = MaterialTodo(id: "t", repertoireId: "song", createdById: "owner", content: "Prepare",
                                updatedAt: "2026-10-01T12:00:00.123456Z", practiceLogId: "l", assigneeId: "cellist",
                                assigneeDisplayName: nil, dueDate: nil, done: false)
        try check(todo.canEdit("cellist", manager: false) && !todo.canDelete("cellist", manager: false) &&
                  !todo.canEdit("other", manager: false) && todo.canDelete("leader", manager: true),
                  "assignee edits but only creator or manager deletes")
        let log = MaterialLog(id: "l", repertoireId: "song", authorId: "leader", authorName: "Leader",
                              content: "Prepare", updatedAt: "2026-10-01T12:10:00.765432Z", anchors: [])
        let (path, bytes) = try MaterialJournal.Entry(log: log, expectedTodos: [todo.id: todo.updatedAt]).delete()
        let deletion = try JSONSerialization.jsonObject(with: bytes) as? [String: Any]
        try check(path == "/logs/l" && deletion?["expectedUpdatedAt"] as? String == log.updatedAt &&
                  deletion?["expectedTodos"] as? [String: String] == [todo.id: todo.updatedAt],
                  "linked task deletion preserves server timestamp precision")

        let file = UploadChoice(bytes: Data([0, 128, 255]), filename: "Demo.pdf", contentType: "application/pdf")
        let direct = UploadChoice.Target(scoreId: "score", uploadUrl: "local", method: "PUT",
                                           headers: ["Content-Type": file.contentType], fields: [:])
        let (body, type) = try file.transferBody(direct)
        try check(body == file.bytes && type == file.contentType, "direct PUT uses the original bytes")
        let post = UploadChoice.Target(scoreId: "score", uploadUrl: "object", method: "POST",
                                       headers: [:], fields: ["Content-Type": file.contentType, "key": "object"])
        let (multipart, contentType) = try file.transferBody(post)
        try check(contentType.hasPrefix("multipart/form-data; boundary=") &&
                  multipart.range(of: Data("name=\"key\"\r\n\r\nobject".utf8)) != nil &&
                  multipart.range(of: file.bytes) != nil, "presigned form fields and binary score")
    }
}
