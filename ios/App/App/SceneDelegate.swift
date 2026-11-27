import UIKit
import Capacitor

/// The Capacitor CLI only writes npm-plugin classes into `packageClassList`.
/// With automatic registration on (the default), `registerPluginType` returns
/// without loading a local plugin. `capacitorDidLoad` runs from `loadView`,
/// before the page is requested, so the plugin script is installed before the
/// workspace calls it.
final class FlybotsBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        // loadView invokes this on the main thread. The plugin is MainActor.
        MainActor.assumeIsolated {
            bridge?.registerPluginInstance(FlybotsQcaPlugin())
        }
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = FlybotsBridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
