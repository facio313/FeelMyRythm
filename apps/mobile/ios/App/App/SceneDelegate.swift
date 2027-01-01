import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    private static func isPublicLink(_ context: UIOpenURLContext) -> Bool {
        context.url.scheme?.lowercased() != CentralLoginRequest.scheme
    }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
#if DEBUG && targetEnvironment(simulator) && FMR_NATIVE_SMOKE
        PlaybackSmoke.write("scene")
#endif

        let controller = FMRBridgeViewController()
        // AuthenticationServices owns the private callback. A cold launch has no verifier.
        let links = connectionOptions.urlContexts.filter(Self.isPublicLink)
        if links.count == connectionOptions.urlContexts.count {
            SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        } else {
            // ConnectionOptions is immutable. Preserve other links until plugins are ready,
            // without handing the system browser callback to the shared URL listener.
            NotificationCenter.default.post(name: .capacitorSceneWillConnect, object: scene)
            let activities = connectionOptions.userActivities
            controller.pendingSceneLinks = { [weak scene] in
                guard let scene else { return }
                if !links.isEmpty { SceneDelegateProxy.shared.scene(scene, openURLContexts: links) }
                for activity in activities { SceneDelegateProxy.shared.scene(scene, continue: activity) }
            }
        }
        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = controller
        window?.makeKeyAndVisible()
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        let links = URLContexts.filter(Self.isPublicLink)
        if !links.isEmpty { SceneDelegateProxy.shared.scene(scene, openURLContexts: links) }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
