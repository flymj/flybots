import UIKit
import Capacitor
import WebKit

private final class ChatKeyboardAccessory: NSObject, WKScriptMessageHandler {
    weak var webView: ChatWebView?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let active = message.body as? Bool,
              let webView, active != webView.chatInputActive else { return }
        webView.chatInputActive = active
    }
}

private final class ChatWebView: WKWebView {
    var chatInputActive = false
    private let emptyAccessory = UIView(frame: .zero)

    override var inputAccessoryView: UIView? {
        chatInputActive ? emptyAccessory : super.inputAccessoryView
    }

}

/// The Capacitor CLI only writes npm-plugin classes into `packageClassList`.
/// With automatic registration on (the default), `registerPluginType` returns
/// without loading a local plugin. `capacitorDidLoad` runs from `loadView`,
/// before the page is requested, so the plugin script is installed before the
/// workspace calls it.
final class FlybotsBridgeViewController: CAPBridgeViewController {
    private let imagePreviews = QcaImagePreviews()

    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        configuration.setURLSchemeHandler(QcaImageSchemeHandler(previews: imagePreviews), forURLScheme: "flybots-preview")
        let handler = ChatKeyboardAccessory()
        let world = WKContentWorld.world(name: "FlybotsChatKeyboard")
        let controller = configuration.userContentController
        controller.add(handler, contentWorld: world, name: "chatInput")
        let script = """
        const report = target => window.webkit.messageHandlers.chatInput.postMessage(
            target instanceof HTMLTextAreaElement && target.matches('.composer-row textarea'));
        document.addEventListener('pointerdown', e => {
            if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) report(e.target);
        }, true);
        document.addEventListener('focusin', e => report(e.target), true);
        document.addEventListener('focusout', e => report(e.relatedTarget), true);
        """
        controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart,
                                              forMainFrameOnly: true, in: world))
        let view = ChatWebView(frame: frame, configuration: configuration)
        handler.webView = view
        return view
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        // loadView invokes this on the main thread. The plugin is MainActor.
        MainActor.assumeIsolated {
            let qca = FlybotsQcaPlugin()
            qca.installImagePreviews(imagePreviews)
            bridge?.registerPluginInstance(qca)
            bridge?.registerPluginInstance(FlybotsDictationPlugin())
            bridge?.registerPluginInstance(FlybotsVoicePlugin())
            bridge?.registerPluginInstance(LocalAgentsPlugin())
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
