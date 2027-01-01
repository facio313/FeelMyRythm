import Foundation

@main
enum FileExportDraftTest {
    static func main() throws {
        for name in ["../score.pdf", "/name.json", "file.txt", "draft.zip/other.pdf"] {
            precondition((try? FileExportDraft(name: name, size: 1)) == nil)
        }
        var draft: FileExportDraft? = try FileExportDraft(name: "악장.zip", size: 4)
        let url = draft!.file
        try draft!.append(Data([0, 255]))
        precondition(!draft!.complete)
        try draft!.append(Data([12, 4]))
        precondition(draft!.complete)
        let saved = try Data(contentsOf: url)
        precondition(saved == Data([0, 255, 12, 4]))
        do {
            try draft!.append(Data([1]))
            preconditionFailure("Unexpected write after complete export")
        } catch {}
        draft = nil
        precondition(!FileManager.default.fileExists(atPath: url.path))
        print("Verified private file export, byte count, invalid paths and cleanup.")
    }
}
