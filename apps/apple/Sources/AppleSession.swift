import SwiftUI

struct AppleAccount: Decodable, Equatable {
    let id: String
    let displayName: String
    let email: String
    let hasPassword: Bool
}

struct CloudHTTPError: LocalizedError {
    let status: Int
    var errorDescription: String? {
        switch status {
        case 400, 422: "입력한 값이나 파일 형식을 확인하세요."
        case 401: "로그인 정보가 만료되었거나 올바르지 않습니다."
        case 403: "이 작업을 수행할 권한이 없습니다."
        case 404: "요청한 자료를 찾지 못했습니다."
        case 409: "다른 사용자가 먼저 변경했습니다. 최신 내용을 확인하세요."
        case 413: "파일이 서버 허용 크기를 넘습니다."
        case 429: "요청이 많습니다. 잠시 뒤 다시 시도하세요."
        default: "서버 요청에 실패했습니다. (\(status))"
        }
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor
final class AppleSession: ObservableObject {
    private struct Pair: Decodable {
        let accessToken: String
        let refreshToken: String
        let tokenType: String
        let expiresIn: Int
        let user: AppleAccount
    }

    @Published private(set) var account: AppleAccount?
    @Published private(set) var generation = UUID()
    @Published private(set) var busy = false
    @Published var browser: CentralSession?
    @Published var notice: String?
    private var central: CentralSession?
    private var pair: Pair?
    private var renew: Task<Void, Error>?
    private let http = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
    let appBaseURL: URL
    let usesSSO: Bool
    private(set) var invalidLocalOrigin = false

    static func localOrigin(_ raw: String) throws -> URL {
        guard let url = URL(string: raw), let host = url.host?.lowercased(),
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              !host.isEmpty, !host.hasSuffix("."), host != "bonifacio.work", !host.hasSuffix(".bonifacio.work"),
              url.path.isEmpty || url.path == "/",
              url.scheme == "https" || (url.scheme == "http" && ["127.0.0.1","localhost","[::1]"].contains(host))
        else { throw RehearsalError("개발 서버는 별도의 HTTPS 원점 또는 이 기기의 localhost를 사용하세요.") }
        return url.appendingPathComponent("")
    }

    init() {
        let mode = Bundle.main.object(forInfoDictionaryKey: "FMRAppleAuthMode") as? String
        usesSSO = mode != "local"
        let source = Bundle.main.object(forInfoDictionaryKey: "FMRAppleLocalOrigin") as? String
        if usesSSO { appBaseURL = CentralSession.home }
        else if let source, !source.isEmpty {
            if let url = try? Self.localOrigin(source) { appBaseURL = url }
            else {
                invalidLocalOrigin = true
                appBaseURL = URL(string: "https://invalid.invalid/")!
            }
        } else { appBaseURL = URL(string: "http://127.0.0.1:8000/")! }
    }

    #if APPLE_CHECKS
    init(testURL: URL) {
        appBaseURL = testURL
        usesSSO = false
    }
    #endif

    private func endpoint(_ path: String) throws -> URL {
        guard path.first == "/", !path.contains("\\"), !path.hasPrefix("//"),
              !path.lowercased().contains("%2f"), !path.lowercased().contains("%5c"),
              let url = URL(string: String(path.dropFirst()), relativeTo: appBaseURL)?.absoluteURL,
              url.scheme == appBaseURL.scheme, url.host == appBaseURL.host, url.port == appBaseURL.port,
              url.user == nil, url.password == nil, url.fragment == nil,
              !url.pathComponents.contains(".."), !url.pathComponents.contains("."),
              url.path.hasPrefix(appBaseURL.appendingPathComponent("api/").path + "/") ||
              url.path.hasPrefix(appBaseURL.appendingPathComponent("ws/").path + "/")
        else { throw URLError(.badURL) }
        return url
    }

    private func deliver(_ req: URLRequest, signedIn: Bool) async throws -> Data {
        let current = generation
        let data: Data
        if usesSSO && signedIn {
            guard let central else { throw CloudHTTPError(status: 401) }
            data = try await central.send(req)
        } else {
            let (bytes, response) = try await http.data(for: req)
            guard let res = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
            guard (200..<300).contains(res.statusCode) else { throw CloudHTTPError(status: res.statusCode) }
            data = bytes
        }
        try Task.checkCancellation()
        guard current == generation else { throw CancellationError() }
        return data
    }

    private func send(_ method: String, _ route: String, _ body: Data? = nil,
                      bearer: String? = nil, contentType: String = "application/json") async throws -> Data {
        var req = URLRequest(url: try endpoint("/api" + route), cachePolicy: .reloadIgnoringLocalCacheData,
                             timeoutInterval: route == "/auth/logout" ? 3 : 15)
        req.httpMethod = method
        req.httpBody = body
        if body != nil { req.setValue(contentType, forHTTPHeaderField: "Content-Type") }
        if let bearer { req.setValue("Bearer " + bearer, forHTTPHeaderField: "Authorization") }
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        return try await deliver(req, signedIn: true)
    }

    func request(_ method: String, _ route: String, body: Data? = nil,
                 contentType: String = "application/json") async throws -> Data {
        guard let token = pair?.accessToken, account != nil else { throw CloudHTTPError(status: 401) }
        let life = generation
        do { return try await send(method, route, body, bearer: token, contentType: contentType) }
        catch let error as CloudHTTPError where error.status == 401 {
            guard life == generation else { throw CancellationError() }
            if token == pair?.accessToken { try await refresh() }
            guard life == generation, let next = pair?.accessToken else { throw CancellationError() }
            do { return try await send(method, route, body, bearer: next, contentType: contentType) }
            catch let second as CloudHTTPError where second.status == 401 {
                if generation == life && next == pair?.accessToken { expire() }
                throw second
            }
        }
    }

    func transfer(_ method: String, url value: String, body: Data? = nil, contentType: String? = nil) async throws -> Data {
        guard account != nil, let url = URL(string: value), url.user == nil, url.password == nil,
              url.fragment == nil, url.host != nil, ["PUT","POST","GET"].contains(method) else { throw URLError(.badURL) }
        let same = url.host == appBaseURL.host && url.port == appBaseURL.port && url.scheme == appBaseURL.scheme
        if same {
            let base = appBaseURL.appendingPathComponent("api/uploads/local").path + "/"
            guard url.standardized.path.hasPrefix(base), url.query != nil else { throw URLError(.badURL) }
        } else if url.scheme != "https" { throw URLError(.secureConnectionFailed) }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 90)
        req.httpMethod = method
        req.httpBody = body
        if let contentType { req.setValue(contentType, forHTTPHeaderField: "Content-Type") }
        req.httpShouldHandleCookies = false
        return try await deliver(req, signedIn: same)
    }

    func webSocket(_ route: String) async throws -> (AppleWireSocket, String) {
        guard route.hasPrefix("/ws/"), let pair, account != nil else { throw CloudHTTPError(status: 401) }
        guard var parts = URLComponents(url: try endpoint(route), resolvingAgainstBaseURL: true) else { throw URLError(.badURL) }
        parts.scheme = usesSSO || appBaseURL.scheme == "https" ? "wss" : "ws"
        guard let url = parts.url else { throw URLError(.badURL) }
        return (AppleWireSocket(url: url, native: usesSSO ? nil : http.webSocketTask(with: url), central: central),
                pair.accessToken)
    }

    func refresh() async throws {
        if let renew { try await renew.value; return }
        guard let saved = pair else { throw CloudHTTPError(status: 401) }
        let life = generation
        let job = Task {
            let body = try JSONEncoder().encode(["refreshToken": saved.refreshToken])
            do {
                let result = try await send("POST", "/auth/refresh", body)
                let next = try decoded(result)
                guard next.user.id == saved.user.id, life == generation else { throw CloudHTTPError(status: 401) }
                pair = next
                account = next.user
            } catch let failure as CloudHTTPError where failure.status == 401 {
                if generation == life { expire() }
                throw failure
            }
        }
        renew = job
        defer { if generation == life { renew = nil } }
        try await job.value
    }

    private func decoded(_ bytes: Data) throws -> Pair {
        let next = try JSONDecoder().decode(Pair.self, from: bytes)
        guard !next.accessToken.isEmpty, !next.refreshToken.isEmpty, !next.user.id.isEmpty,
              next.tokenType == "bearer", next.expiresIn > 0, !usesSSO || !next.user.hasPassword
        else { throw CloudHTTPError(status: 401) }
        return next
    }

    private func authenticate(_ path: String, _ body: Data?) async throws {
        let response = try await send("POST", path, body)
        let next = try decoded(response)
        let profile = try await send("GET", "/users/me", bearer: next.accessToken)
        let user = try JSONDecoder().decode(AppleAccount.self, from: profile)
        guard next.user.id == user.id, !usesSSO || !user.hasPassword else { throw CloudHTTPError(status: 401) }
        pair = next
        generation = UUID()
        account = user
    }

    func localLogin(email: String, password: String) async throws {
        guard !usesSSO, !invalidLocalOrigin, account == nil, !busy else { throw RehearsalError("로그인 설정을 확인하세요.") }
        busy = true
        defer { busy = false }
        let data = try JSONEncoder().encode(["email":email.trimmingCharacters(in: .whitespaces), "password":password])
        try await authenticate("/auth/login", data)
    }

    func openLogin() {
        guard usesSSO, account == nil, !busy, browser == nil else { return }
        let connection = CentralSession()
        connection.onAuthenticated = { [weak self, weak connection] in
            guard let self, let connection, self.browser === connection else { return }
            self.busy = true
            self.central = connection
            Task {
                defer { self.busy = false }
                do { try await self.authenticate("/auth/sso", nil) }
                catch {
                    if self.central === connection {
                        self.clear()
                        self.notice = "중앙 로그인 정보를 확인하지 못했습니다. 계정의 앱 접근 권한과 연결을 확인하세요."
                    }
                }
                if self.browser === connection { self.browser = nil }
            }
        }
        connection.onExpired = { [weak self, weak connection] in
            if self?.central === connection { self?.expire() }
        }
        browser = connection
        connection.open()
    }

    func cancelLogin() {
        guard let browser else { return }
        if account == nil { clear() }
        else if browser !== central { browser.close() }
        self.browser = nil
    }

    private func clear() {
        generation = UUID()
        renew?.cancel()
        renew = nil
        pair = nil
        account = nil
        browser?.close()
        central?.close()
        central = nil
        browser = nil
    }

    private func expire() {
        clear()
        notice = "서버 세션이 종료되었습니다. 다시 로그인하세요."
    }

    func logout() async {
        guard !busy, let pair else { return }
        busy = true
        defer { clear(); busy = false }
        renew?.cancel()
        generation = UUID()
        account = nil
        var revoked = false
        do {
            let data = try JSONEncoder().encode(["refreshToken":pair.refreshToken])
            _ = try await send("POST", "/auth/logout", data)
            revoked = true
        } catch { notice = "기기에서 로그아웃했습니다. 서버 세션 종료는 확인하지 못했습니다." }
        if let central, !(await central.signOut()), revoked {
            notice = "이 기기의 연결을 닫았습니다. 중앙 로그아웃은 확인하지 못했습니다."
        }
    }
}
