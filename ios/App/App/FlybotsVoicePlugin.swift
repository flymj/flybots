// Only call controls, transcripts and status cross the WebView bridge.
// The app keeps its existing background-audio entitlement for live calls.
import Capacitor
import FlyVoice
import SwiftUI
import UIKit

@objc(FlybotsVoicePlugin)
@MainActor
final class FlybotsVoicePlugin: CAPPlugin, CAPBridgedPlugin {
    nonisolated let identifier = "FlybotsVoice"
    nonisolated let jsName = "FlybotsVoice"
    nonisolated var pluginMethods: [CAPPluginMethod] {
        [
            CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "answer", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "setMuted", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        ]
    }

    private let voice = VoiceCall(applicationName: "Flybots")

    override nonisolated func load() {
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(enteredBackground),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )
    }

    @objc nonisolated func status(_ call: CAPPluginCall) {
        Task { @MainActor in
            call.resolve(VoiceConfigStore.statusPayload())
        }
    }

    @objc nonisolated func configure(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let presenter = self.bridge?.viewController, presenter.presentedViewController == nil else {
                call.reject("无法打开实时语音设置窗口。", "busy")
                return
            }
            var resolved = false
            let view = VoiceSettingsView(initial: VoiceConfigStore.loadConfig()) { _ in
                guard !resolved else { return }
                resolved = true
                presenter.dismiss(animated: true) {
                    call.resolve(VoiceConfigStore.statusPayload())
                }
            }
            let host = UIHostingController(rootView: view)
            host.isModalInPresentation = true
            presenter.present(host, animated: true)
            if host.presentingViewController == nil && !resolved {
                resolved = true
                call.resolve(VoiceConfigStore.statusPayload())
            }
        }
    }

    @objc nonisolated func start(_ call: CAPPluginCall) {
        let agent = call.getString("agentName") ?? "Agent"
        let recap = call.getString("recap") ?? ""
        Task { @MainActor [self] in
            do {
                let started = try await self.voice.startBridged(agent: agent, recap: recap) { [weak self] event in
                    self?.notifyListeners("voiceEvent", data: event)
                }
                call.resolve(["callId": started.callId, "label": started.label])
            } catch let error as VoiceCallError {
                call.reject(error.message, error.code)
            } catch {
                call.reject("无法发起语音通话。", "unavailable")
            }
        }
    }

    @objc nonisolated func answer(_ call: CAPPluginCall) {
        let callId = call.getString("callId") ?? ""
        let askId = call.getString("askId") ?? ""
        let text = call.getString("text") ?? ""
        Task { @MainActor in
            self.voice.answer(callId: callId, askId: askId, text: text)
            call.resolve()
        }
    }

    @objc nonisolated func setMuted(_ call: CAPPluginCall) {
        let callId = call.getString("callId") ?? ""
        let muted = call.getBool("muted") ?? false
        Task { @MainActor in
            self.voice.setMuted(muted, callId: callId)
            call.resolve()
        }
    }

    @objc nonisolated func stop(_ call: CAPPluginCall) {
        let callId = call.getString("callId") ?? ""
        Task { @MainActor in
            self.voice.stop(callId: callId.isEmpty ? nil : callId)
            call.resolve()
        }
    }

    @objc private nonisolated func enteredBackground() {
        Task { @MainActor in
            if !self.voice.live { self.voice.stop() }
        }
    }
}
