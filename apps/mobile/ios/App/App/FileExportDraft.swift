import Foundation

final class FileExportDraft {
    static let root = FileManager.default.temporaryDirectory.appendingPathComponent("fmr-exports", isDirectory: true)
    let id = UUID().uuidString
    let file: URL
    private let directory: URL
    private let size: Int
    private var written = 0

    init(name: String, size: Int) throws {
        guard size > 0, !name.hasPrefix("."), !name.contains("/"), !name.contains("\\"),
              !name.contains("\0"), ["pdf", "musicxml", "json", "zip"].contains((name as NSString).pathExtension)
        else { throw CocoaError(.fileWriteInvalidFileName) }
        self.size = size
        directory = Self.root.appendingPathComponent(id, isDirectory: true)
        file = directory.appendingPathComponent(name, isDirectory: false)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data().write(to: file, options: .completeFileProtection)
    }

    func append(_ data: Data) throws {
        guard !data.isEmpty, data.count <= size - written else { throw CocoaError(.fileWriteUnknown) }
        let handle = try FileHandle(forWritingTo: file)
        do {
            try handle.seekToEnd()
            try handle.write(contentsOf: data)
            try handle.close()
            written += data.count
        } catch {
            try? handle.close()
            throw error
        }
    }

    var complete: Bool { written == size }

    deinit {
        do {
            try FileManager.default.removeItem(at: directory)
        } catch {
            NSLog("Could not clean up temporary export")
        }
    }
}
