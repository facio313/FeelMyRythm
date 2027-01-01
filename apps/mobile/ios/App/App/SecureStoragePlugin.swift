import Capacitor
import Security
#if DEBUG && targetEnvironment(simulator) && FMR_NATIVE_SMOKE
import WebKit

// Only the simulator test build writes checkpoints. Never include WebView contents,
// auth data, URLs, or native error descriptions in the CI report.
enum PlaybackSmoke {
    static func write(_ value: String, final: Bool = false) {
        let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        let file = directory.appendingPathComponent(final ? "fmr-playback-result" : "fmr-playback-stage")
        // A subsequent web error screen must not replace the original native failure.
        if final && FileManager.default.fileExists(atPath: file.path) { return }
        do {
            try value.write(to: file, atomically: true, encoding: .utf8)
        } catch {
            assertionFailure("Could not report the simulator playback check")
        }
    }
}
#endif

@objc(SecureStoragePlugin)
public final class SecureStoragePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SecureStoragePlugin"
    public let jsName = "SecureStorage"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise)
    ]

    private var service: String {
        Bundle.main.bundleIdentifier ?? "work.bonifacio.feelmyrythm"
    }

    @objc public func get(_ call: CAPPluginCall) {
        guard let key = required(call, name: "key") else { return }
        var query = baseQuery(key: key)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)

        if status == errSecItemNotFound {
            call.resolve(["value": NSNull()])
            return
        }
        guard status == errSecSuccess else {
#if DEBUG && targetEnvironment(simulator) && FMR_NATIVE_SMOKE
            PlaybackSmoke.write(status == errSecMissingEntitlement ? "failed:keychain-entitlement" : "failed:keychain-read", final: true)
#endif
            call.reject("Secure value could not be read")
            return
        }
        guard let data = item as? Data, let value = String(data: data, encoding: .utf8) else {
            call.reject("Secure value has invalid encoding", "FMR_INVALID_SECURE_VALUE")
            return
        }
        call.resolve(["value": value])
    }

    @objc public func set(_ call: CAPPluginCall) {
        guard let key = required(call, name: "key"),
              let value = required(call, name: "value"),
              let data = value.data(using: .utf8) else { return }

        let query = baseQuery(key: key)
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var item = query
            attributes.forEach { item[$0.key] = $0.value }
            status = SecItemAdd(item as CFDictionary, nil)
        }
        guard status == errSecSuccess else {
            call.reject("Secure value could not be stored")
            return
        }
        call.resolve()
    }

    @objc public func remove(_ call: CAPPluginCall) {
        guard let key = required(call, name: "key") else { return }
        let status = SecItemDelete(baseQuery(key: key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            call.reject("Secure value could not be removed")
            return
        }
        call.resolve()
    }

    private func required(_ call: CAPPluginCall, name: String) -> String? {
        guard let value = call.getString(name), !value.isEmpty else {
            call.reject("\(name) is required")
            return nil
        }
        return value
    }

    private func baseQuery(key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key
        ]
    }
}

extension CAPPlugin {
    // Capacitor 8.6 resets the existing plugins on a main-document navigation
    // or a WebKit process exit. Drain the previous document's plugin calls first.
    func afterDocumentReset(_ action: @escaping () -> Void) {
        eventListeners?.removeAllObjects()
        if let queue = (bridge as? CapacitorBridge)?.dispatchQueue {
            queue.async(execute: DispatchWorkItem(block: action))
        } else {
            action()
        }
    }
}

public final class FMRBridgeViewController: CAPBridgeViewController {
    var pendingSceneLinks: (() -> Void)?

    public override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        let deliver = pendingSceneLinks
        pendingSceneLinks = nil
        deliver?()
#if DEBUG && targetEnvironment(simulator) && FMR_NATIVE_SMOKE
        runPlaybackSmoke()
#endif
    }

#if DEBUG && targetEnvironment(simulator) && FMR_NATIVE_SMOKE
    // Only built by the simulator CI job. Never accept a script from a URL or launch argument.
    private var checkingPlayback = false
    private var lastStage: String?
    private func runPlaybackSmoke() {
        guard !checkingPlayback else { return }
        checkingPlayback = true
        PlaybackSmoke.write("appeared")
        guard let source = Bundle.main.url(forResource: "playback", withExtension: "mjs", subdirectory: "public"),
              let script = try? String(contentsOf: source, encoding: .utf8) else {
            PlaybackSmoke.write("failed:fixture", final: true)
            return
        }
        checkPlayback(script)
    }

    private func checkPlayback(_ script: String) {
        guard let webView else {
            PlaybackSmoke.write("failed:webview", final: true)
            return
        }
        webView.evaluateJavaScript(script) { [weak self] value, error in
            guard let self = self else { return }
            let stage = value as? String ?? (error == nil ? "empty-response" : "javascript-error")
            if stage == "passed" || stage.hasPrefix("failed:") {
                PlaybackSmoke.write(stage, final: true)
                return
            }
            if self.lastStage != stage {
                self.lastStage = stage
                PlaybackSmoke.write(stage)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in self?.checkPlayback(script) }
        }
    }
#endif

    public override func capacitorDidLoad() {
#if DEBUG && targetEnvironment(simulator) && FMR_NATIVE_SMOKE
        PlaybackSmoke.write("bridge")
#endif
        bridge?.registerPluginInstance(SecureStoragePlugin())
        bridge?.registerPluginInstance(FileExportPlugin())
        if Bundle.main.bundleIdentifier == CentralLoginRequest.scheme {
            bridge?.registerPluginInstance(CentralAuthPlugin())
        }
        bridge?.registerPluginInstance(NativeAudioPlugin())
    }
}
