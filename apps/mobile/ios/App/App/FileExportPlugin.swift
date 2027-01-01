import Capacitor
import UIKit

@objc(FileExportPlugin)
public final class FileExportPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "FileExportPlugin"
    public let jsName = "FileExport"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "begin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "append", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discard", returnType: CAPPluginReturnPromise)
    ]

    private let queue = DispatchQueue(label: "work.bonifacio.feelmyrythm.export")
    private var draft: FileExportDraft?
    private var pending: CAPPluginCall?

    @objc override public func load() {
        queue.async {
            let root = FileExportDraft.root
            guard FileManager.default.fileExists(atPath: root.path) else { return }
            do {
                for directory in try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
                    where UUID(uuidString: directory.lastPathComponent) != nil {
                    try FileManager.default.removeItem(at: directory)
                }
            } catch {
                NSLog("Could not clean up abandoned exports")
            }
        }
    }

    @objc public func begin(_ call: CAPPluginCall) {
        queue.async {
            guard self.draft == nil, let name = call.getString("name"), let size = call.getInt("size")
            else { call.reject("Cannot start file export"); return }
            do {
                let draft = try FileExportDraft(name: name, size: size)
                self.draft = draft
                call.resolve(["id": draft.id])
            } catch {
                call.reject("Cannot prepare a temporary file")
            }
        }
    }

    @objc public func append(_ call: CAPPluginCall) {
        queue.async {
            guard let draft = self.draft, draft.id == call.getString("id"), self.pending == nil,
                  let encoded = call.getString("data"), encoded.utf8.count <= 256 * 1024,
                  let data = Data(base64Encoded: encoded)
            else { call.reject("Invalid file chunk"); return }
            do {
                try draft.append(data)
                call.resolve()
            } catch {
                self.draft = nil
                call.reject("Cannot write file chunk")
            }
        }
    }

    @objc public func save(_ call: CAPPluginCall) {
        queue.async {
            guard let draft = self.draft, draft.id == call.getString("id"),
                  draft.complete, self.pending == nil
            else { call.reject("File export is incomplete"); return }
            self.pending = call
            DispatchQueue.main.async {
                guard let parent = self.bridge?.viewController, parent.view.window != nil,
                      parent.presentedViewController == nil else {
                    self.finish(saved: nil)
                    return
                }
                let picker = UIDocumentPickerViewController(forExporting: [draft.file], asCopy: true)
                picker.delegate = self
                parent.present(picker, animated: true)
            }
        }
    }

    @objc public func discard(_ call: CAPPluginCall) {
        queue.async {
            if self.draft?.id == call.getString("id"), self.pending == nil { self.draft = nil }
            call.resolve()
        }
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finish(saved: false)
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finish(saved: urls.isEmpty ? nil : true)
    }

    private func finish(saved: Bool?) {
        queue.async {
            let call = self.pending
            self.pending = nil
            self.draft = nil
            if let saved { call?.resolve(["saved": saved]) }
            else { call?.reject("Cannot save file") }
        }
    }
}
