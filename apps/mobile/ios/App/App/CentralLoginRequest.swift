import CryptoKit
import Foundation
import Security

// The verifier stays in memory. Only a single-use code returns via the private fragment.
final class CentralLoginRequest {
    static let scheme = "work.bonifacio.feelmyrythm"
    static let logout = "https://bonifacio.work/sso/logout"
    static let lifetime: TimeInterval = 300
    private let state: String
    private let createdAt: Date
    private var used = false
    private var expired = false
    let verifier: String
    let authorizeURL: URL

    init?(now: Date = Date()) {
        guard let state = Self.randomToken(), let verifier = Self.randomToken() else { return nil }
        let challenge = Self.base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
        let authorize = "https://bonifacio.work/sso/mobile/authorize?client_id=feelmyrythm"
        guard let url = URL(string: authorize + "&state=\(state)&code_challenge=\(challenge)&code_challenge_method=S256") else {
            return nil
        }
        self.state = state
        self.verifier = verifier
        self.authorizeURL = url
        self.createdAt = now
    }

    func hasExpired(at now: Date) -> Bool {
        let age = now.timeIntervalSince(createdAt)
        if age < 0 || age >= Self.lifetime { expired = true }
        return expired
    }

    func consume(_ url: URL, now: Date = Date()) -> String? {
        let prefix = Self.scheme + ":/sso/callback#"
        guard !used, !hasExpired(at: now), url.absoluteString.hasPrefix(prefix) else { return nil }
        let fields = url.absoluteString.dropFirst(prefix.count).split(separator: "&", omittingEmptySubsequences: false)
        guard fields.count == 2,
              fields.contains(where: { $0 == "state=" + state }),
              let codeField = fields.first(where: { $0.hasPrefix("code=") }) else { return nil }
        let code = String(codeField.dropFirst(5))
        guard code.utf8.count == 43, code.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else {
            return nil
        }
        used = true
        return code
    }

    private static func randomToken() -> String? {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { return nil }
        return base64URL(Data(bytes))
    }

    private static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
