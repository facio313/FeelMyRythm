import Capacitor
import Security
#if DEBUG && targetEnvironment(simulator) && FMR_NATIVE_SMOKE
import WebKit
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
    private func runPlaybackSmoke() {
        guard !checkingPlayback else { return }
        checkingPlayback = true
        guard let source = Bundle.main.url(forResource: "playback", withExtension: "mjs", subdirectory: "public"),
              let script = try? String(contentsOf: source, encoding: .utf8) else {
            reportSmoke("failed:fixture")
            return
        }
        checkPlayback(script)
    }

    private func checkPlayback(_ script: String) {
        webView?.evaluateJavaScript(script) { [weak self] value, _ in
            guard let self = self else { return }
            if let result = value as? String, result == "passed" || result.hasPrefix("failed:") {
                self.reportSmoke(result)
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in self?.checkPlayback(script) }
            }
        }
    }

    private func reportSmoke(_ result: String) {
        let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        do {
            try result.write(to: directory.appendingPathComponent("fmr-playback-result"), atomically: true, encoding: .utf8)
        } catch {
            assertionFailure("Could not report the simulator playback result")
        }
    }
#endif

    public override func capacitorDidLoad() {
        bridge?.registerPluginInstance(SecureStoragePlugin())
        bridge?.registerPluginInstance(FileExportPlugin())
        if Bundle.main.bundleIdentifier == CentralLoginRequest.scheme {
            bridge?.registerPluginInstance(CentralAuthPlugin())
        }
        bridge?.registerPluginInstance(NativeAudioPlugin())
    }
}
