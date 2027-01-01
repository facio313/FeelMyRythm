import AuthenticationServices
import Capacitor
import UIKit

@objc(CentralAuthPlugin)
public final class CentralAuthPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "CentralAuthPlugin"
    public let jsName = "CentralAuth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "logout", returnType: CAPPluginReturnPromise)
    ]

    private var session: ASWebAuthenticationSession?
    private var pending: CAPPluginCall?
    private var request: CentralLoginRequest?
    private weak var presentationWindow: UIWindow?
    // The bridge serializes JS calls, while AuthenticationServices runs on main.
    private var queuedDocument: UUID?
    private var activeDocument: UUID?

    @objc override public func removeAllListeners(_ call: CAPPluginCall?) {
        if let call {
            super.removeAllListeners(call)
            return
        }
        // The old page's promise callbacks were already discarded by Capacitor.
        let document = UUID()
        activeDocument = document
        let previous = session
        _ = clear()
        previous?.cancel()
        afterDocumentReset { [weak self] in self?.queuedDocument = document }
    }

    deinit {
        if let session { DispatchQueue.main.async { session.cancel() } }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        presentationWindow ?? ASPresentationAnchor()
    }

    @objc public func start(_ call: CAPPluginCall) {
        // Retain the plugin for setup only. The browser callback and expiry
        // timer below must not keep an abandoned session alive.
        let document = queuedDocument
        DispatchQueue.main.async { [self] in
            guard self.activeDocument == document else { return }
            guard self.pending == nil else {
                call.reject("진행 중인 중앙 로그인을 먼저 마치거나 취소해 주세요.", "BUSY")
                return
            }
            guard let window = self.bridge?.viewController?.view.window, let request = CentralLoginRequest() else {
                call.reject("중앙 로그인을 준비할 수 없습니다.", "UNAVAILABLE")
                return
            }
            self.presentationWindow = window
            self.pending = call
            self.request = request
            let session = ASWebAuthenticationSession(
                url: request.authorizeURL, callbackURLScheme: CentralLoginRequest.scheme
            ) { [weak self, weak request] url, error in
                DispatchQueue.main.async {
                    guard let self, let request, self.request === request else { return }
                    let active = self.clear()
                    let now = Date()
                    if request.hasExpired(at: now) {
                        active?.reject("중앙 로그인 시간이 만료됐습니다.", "EXPIRED")
                    } else if let failure = error as? ASWebAuthenticationSessionError, failure.code == .canceledLogin {
                        active?.reject("중앙 로그인을 취소했습니다.", "CANCELED")
                    } else if error == nil, let url, let code = request.consume(url, now: now) {
                        active?.resolve(["code": code, "codeVerifier": request.verifier])
                    } else {
                        active?.reject("중앙 로그인 응답을 확인할 수 없습니다.", "INVALID_CALLBACK")
                    }
                }
            }
            self.session = session
            session.presentationContextProvider = self
            guard session.start() else {
                self.clear()?.reject("시스템 브라우저를 열 수 없습니다.", "UNAVAILABLE")
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + CentralLoginRequest.lifetime) { [weak self, weak request] in
                guard let self, let request, self.request === request else { return }
                self.cancelPending(expired: true)
            }
        }
    }

    @objc public func cancel(_ call: CAPPluginCall) {
        let document = queuedDocument
        DispatchQueue.main.async {
            guard self.activeDocument == document else { return }
            self.cancelPending()
            call.resolve()
        }
    }

    @objc public func logout(_ call: CAPPluginCall) {
        let document = queuedDocument
        DispatchQueue.main.async { [weak self] in
            guard let self, self.activeDocument == document else { return }
            self.cancelPending()
            guard let url = URL(string: CentralLoginRequest.logout) else {
                call.reject("중앙 로그아웃 주소를 확인할 수 없습니다.", "UNAVAILABLE")
                return
            }
            UIApplication.shared.open(url, options: [:]) { [weak self] opened in
                guard let self, self.activeDocument == document else { return }
                if opened {
                    call.resolve()
                } else {
                    call.reject("중앙 로그아웃 창을 열 수 없습니다.", "UNAVAILABLE")
                }
            }
        }
    }

    private func clear() -> CAPPluginCall? {
        let active = pending
        pending = nil
        request = nil
        session = nil
        presentationWindow = nil
        return active
    }

    private func cancelPending(expired: Bool = false) {
        let previous = session
        let active = clear()
        previous?.cancel()
        if expired {
            active?.reject("중앙 로그인 시간이 만료됐습니다.", "EXPIRED")
        } else {
            active?.reject("중앙 로그인을 취소했습니다.", "CANCELED")
        }
    }
}
