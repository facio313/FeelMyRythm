import SwiftUI
import WebKit

// Only the app's signed-in, same-origin landing page can carry requests.
// No password, Safari cookie, or WebKit cookie is read by the native layer.
@MainActor
final class CentralSession: NSObject, WKNavigationDelegate, ObservableObject {
    static let home = URL(string: "https://bonifacio.work/feelmyrythm/")!
    private let landing: URL
    private let world = WKContentWorld.world(name: "FeelMyRythm.Account")
    let view: WKWebView
    @Published var waiting = true
    @Published var problem: String?
    var onAuthenticated: (() -> Void)?
    var onExpired: (() -> Void)?
    private(set) var active = false
    private var stopped = false
    private var timeout: Task<Void, Never>?

    override init() {
        landing = Self.home.appendingPathComponent("apple-session.html")
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        view = WKWebView(frame: .zero, configuration: config)
        super.init()
        view.navigationDelegate = self
        view.allowsBackForwardNavigationGestures = false
    }

    func open() {
        problem = nil
        waiting = true
        stopped = false
        timeout?.cancel()
        timeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(300))
            guard !Task.isCancelled, let self, !self.active else { return }
            self.stopped = true
            self.view.stopLoading()
            self.error("로그인 시간이 지났습니다. 다시 시도하세요.")
        }
        view.load(URLRequest(url: landing, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))
    }

    private func error(_ text: String) {
        waiting = false
        problem = text
        if active {
            active = false
            onExpired?()
        }
    }

    func close() {
        stopped = true
        timeout?.cancel()
        view.stopLoading()
        view.navigationDelegate = nil
        active = false
        onAuthenticated = nil
        onExpired = nil
        view.loadHTMLString("", baseURL: nil)
    }

    func signOut() async -> Bool {
        guard active else { close(); return false }
        defer { close() }
        // The central sign-out route can be a browser application. Let it run in this
        // ephemeral store, then independently check whether the protected page redirects.
        let signOut = WKWebView(frame: .zero, configuration: view.configuration)
        signOut.navigationDelegate = self
        defer {
            signOut.navigationDelegate = nil
            signOut.stopLoading()
        }
        guard let target = URL(string: "/sso/logout", relativeTo: landing)?.absoluteURL else { return false }
        signOut.load(URLRequest(url: target, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 3))
        let result = try? await evaluate("""
            const control = new AbortController()
            const deadline = setTimeout(() => control.abort(), 3000)
            try {
              while (!control.signal.aborted) {
                await new Promise(resolve => setTimeout(resolve, 250))
                const response = await fetch(location.href, {credentials:'same-origin',
                  redirect:'manual', cache:'no-store', signal:control.signal})
                if (response.type === 'opaqueredirect' || response.status === 401) return true
              }
              return false
            } finally { clearTimeout(deadline) }
            """)
        return result as? Bool == true
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, url.scheme == "https", url.host == "bonifacio.work",
              url.port == nil || url.port == 443, url.user == nil, url.password == nil,
              !stopped, action.targetFrame?.isMainFrame == true else {
            decisionHandler(.cancel)
            return
        }
        if webView !== view {
            decisionHandler(active && (url.path == "/sso" || url.path.hasPrefix("/sso/")) ? .allow : .cancel)
            return
        }
        guard !active else { decisionHandler(.cancel); return }
        if url.path == landing.path || url.path == "/sso" || url.path.hasPrefix("/sso/") {
            waiting = true
            decisionHandler(.allow)
        } else if url.path == "/" || url.path == "/feelmyrythm/" {
            decisionHandler(.cancel)
            view.load(URLRequest(url: landing))
        } else { decisionHandler(.cancel) }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === view else { return }
        waiting = false
        guard webView.url == landing, !stopped, !active else { return }
        Task {
            let recognized = try? await webView.callAsyncJavaScript(
                "return document.querySelector('meta[name=fmr-apple-session]')?.content === '1'",
                arguments: [:], in: nil, contentWorld: world)
            guard !stopped, webView.url == landing else { return }
            guard recognized as? Bool == true else {
                error("서버에 Apple 로그인 연결 페이지가 준비되지 않았습니다.")
                return
            }
            timeout?.cancel()
            active = true
            onAuthenticated?()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError failure: Error) {
        if webView === view && (failure as NSError).code != NSURLErrorCancelled { error("로그인 페이지를 열 수 없습니다.") }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError failure: Error) {
        self.webView(webView, didFail: navigation, withError: failure)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === view else { return }
        error("로그인 연결이 종료됐습니다. 다시 연결하세요.")
    }

    func evaluate(_ script: String, _ args: [String: Any] = [:]) async throws -> Any? {
        guard active, !stopped, let url = view.url, url.host == landing.host, url.scheme == "https",
              url == landing else { throw CloudHTTPError(status: 401) }
        let value = try await view.callAsyncJavaScript("""
            if (location.origin !== 'https://bonifacio.work' || location.pathname !== '/feelmyrythm/apple-session.html')
              throw new Error('Invalid session')
            globalThis.fmrSockets ??= new Map()
            """ + "\n" + script, arguments: args, in: nil, contentWorld: world)
        guard active, !stopped else { throw CancellationError() }
        return value
    }

    func send(_ req: URLRequest) async throws -> Data {
        guard let url = req.url, url.host == "bonifacio.work", url.scheme == "https",
              url.port == nil || url.port == 443, url.user == nil, url.password == nil,
              url.standardized.path.hasPrefix("/feelmyrythm/api/") else { throw URLError(.unsupportedURL) }
        let args: [String: Any] = ["target": url.absoluteString, "verb": req.httpMethod ?? "GET",
            "headers": req.allHTTPHeaderFields ?? [:], "encoded": req.httpBody?.base64EncodedString() ?? "",
            "delay": Int(req.timeoutInterval * 1000)]
        let result = try await evaluate("""
            const timeout = new AbortController()
            const handle = setTimeout(() => timeout.abort(), delay)
            try {
              const response = await fetch(target, {
                method: verb, headers, credentials: 'same-origin', mode: 'same-origin',
                body: encoded ? Uint8Array.from(atob(encoded), c => c.charCodeAt(0)) : undefined,
                redirect: 'manual', cache: 'no-store', signal: timeout.signal
              })
              if (!response.ok) return {status: response.status || 401}
              const blob = await response.blob()
              if (blob.size > 80000000) return {status:413}
              if (!blob.size) return {status:response.status, data:''}
              const data = await new Promise((resolve, reject) => {
                const reader = new FileReader()
                reader.onload = () => resolve(reader.result.split(',')[1])
                reader.onerror = () => reject(new Error('read failed'))
                reader.readAsDataURL(blob)
              })
              return {status:response.status, data}
            } finally { clearTimeout(handle) }
            """, args) as? [String: Any]
        guard let status = result?["status"] as? Int else { throw URLError(.badServerResponse) }
        guard (200..<300).contains(status) else { throw CloudHTTPError(status: status) }
        guard let content = result?["data"] as? String, let bytes = Data(base64Encoded: content) else {
            throw URLError(.cannotDecodeContentData)
        }
        return bytes
    }
}

#if os(macOS)
struct CentralPortal: NSViewRepresentable {
    let browser: CentralSession
    func makeNSView(context: Context) -> WKWebView { browser.view }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}
#else
struct CentralPortal: UIViewRepresentable {
    let browser: CentralSession
    func makeUIView(context: Context) -> WKWebView { browser.view }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
#endif
