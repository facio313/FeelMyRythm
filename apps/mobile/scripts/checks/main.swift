import CryptoKit
import Foundation

let now = Date()
let request = CentralLoginRequest(now: now)!
let authorize = URLComponents(url: request.authorizeURL, resolvingAgainstBaseURL: false)!
let state = authorize.queryItems!.first(where: { $0.name == "state" })!.value!
let challenge = Data(SHA256.hash(data: Data(request.verifier.utf8))).base64EncodedString()
    .replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
precondition(request.verifier.count == 43 && state.count == 43)
precondition(!request.authorizeURL.absoluteString.contains(request.verifier))
precondition(request.authorizeURL.absoluteString ==
    "https://bonifacio.work/sso/mobile/authorize?client_id=feelmyrythm&state=\(state)&code_challenge=\(challenge)&code_challenge_method=S256")
let code = String(repeating: "a", count: 43)
let raw = "work.bonifacio.feelmyrythm:/sso/callback#code=\(code)&state=\(state)"
let callback = URL(string: raw)!
for invalid in [
    raw.replacingOccurrences(of: state, with: String(repeating: "b", count: 43)),
    raw.replacingOccurrences(of: ":/sso/", with: "://sso/"),
    raw.replacingOccurrences(of: "#", with: "?"),
    raw.replacingOccurrences(of: "code=", with: "state="),
    raw.replacingOccurrences(of: "callback#", with: "callback/?return=other#"),
    raw.replacingOccurrences(of: CentralLoginRequest.scheme + ":", with: "feelmyrythm:"),
    raw + "&state=" + state,
    raw + "&code=" + code,
    raw.replacingOccurrences(of: code, with: String(code.dropFirst()))
] {
    precondition(request.consume(URL(string: invalid)!) == nil)
}
precondition(CentralLoginRequest()!.consume(callback) == nil)
let reversed = URL(string: CentralLoginRequest.scheme + ":/sso/callback#state=" + state + "&code=" + code)!
precondition(request.consume(reversed, now: now.addingTimeInterval(299.999)) == code)
precondition(request.consume(callback, now: now.addingTimeInterval(299.999)) == nil)
for invalidTime in [-1.0, 300.0] {
    let expired = CentralLoginRequest(now: now)!
    let login = URLComponents(url: expired.authorizeURL, resolvingAgainstBaseURL: false)!
    let lateState = login.queryItems!.first(where: { $0.name == "state" })!.value!
    let late = URL(string: raw.replacingOccurrences(of: state, with: lateState))!
    precondition(expired.consume(late, now: now.addingTimeInterval(invalidTime)) == nil)
    precondition(expired.consume(late, now: now.addingTimeInterval(1)) == nil)
}
precondition(CentralLoginRequest.logout == "https://bonifacio.work/sso/logout")
print("iOS central login request and callback checks passed.")
