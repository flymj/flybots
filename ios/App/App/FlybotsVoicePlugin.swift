// Capacitor plugin bridging native Bailian (Token Plan / Pay-as-you-go),
// OpenAI Realtime, and Google Gemini Live voice calls to the shared
// QcaWorkspace. Only control events and captions cross the WebView bridge;
// API keys live in Keychain and raw PCM stays in AVAudioEngine.
import AVFoundation
import Capacitor
import Foundation
import SwiftUI
import UIKit

private final class VoiceSocketOpenDelegate: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
    var onOpen: (@Sendable () -> Void)?

    func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didOpenWithProtocol protocol: String?
    ) {
        onOpen?()
    }
}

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

    private var activeCall: VoiceCallMachine?
    private var socket: URLSessionWebSocketTask?
    private var socketDelegate: VoiceSocketOpenDelegate?
    private var audioEngine = VoiceAudioEngine()
    private var urlSession: URLSession?
    private var connectTimeoutTask: Task<Void, Never>?
    private var settleTask: Task<Void, Never>?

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
            let initial = VoiceConfigStore.loadConfig()
            let saved: Bool = await withCheckedContinuation { continuation in
                var resolved = false
                let view = VoiceSettingsView(initial: initial) { didSave in
                    guard !resolved else { return }
                    resolved = true
                    presenter.dismiss(animated: true) {
                        continuation.resume(returning: didSave)
                    }
                }
                let host = UIHostingController(rootView: view)
                host.isModalInPresentation = true
                presenter.present(host, animated: true)
                if host.presentingViewController == nil && !resolved {
                    resolved = true
                    continuation.resume(returning: false)
                }
            }
            _ = saved
            call.resolve(VoiceConfigStore.statusPayload())
        }
    }

    @objc nonisolated func start(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard self.activeCall == nil else {
                call.reject("已经有一个语音通话了，请先挂断。", "conversation_busy")
                return
            }

            let config = VoiceConfigStore.loadConfig()
            guard let apiKey = VoiceConfigStore.loadAPIKey(for: config.protocolKind) else {
                call.reject("还没有配置 \(config.label) API Key。", "invalid_request")
                return
            }
            if let problem = VoiceConfig.validateModel(url: config.url, model: config.model) {
                call.reject(problem, "invalid_request")
                return
            }

            let granted = await AVAudioApplication.requestRecordPermission()
            guard granted else {
                call.reject("请在 iOS 设置中允许 Flybots 使用麦克风。", "not_granted")
                return
            }

            let agentName = String((call.getString("agentName") ?? "Agent").prefix(200))
            let recap = String((call.getString("recap") ?? "").prefix(8_000))
            let callId = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
            let instructions = VoiceProtocolCodec.instructions(agentName: agentName, recap: recap)
            let machine = VoiceCallMachine(callId: callId, config: config, instructions: instructions, apiKey: apiKey)

            let isGemini = config.protocolKind.wireProtocol == .gemini
            guard var components = URLComponents(string: config.url) else {
                call.reject("接口地址无效。", "invalid_request")
                return
            }
            components.queryItems = isGemini
                ? [URLQueryItem(name: "key", value: apiKey)]
                : [URLQueryItem(name: "model", value: config.model)]
            guard let wsURL = components.url else {
                call.reject("无法构造实时语音连接地址。", "invalid_request")
                return
            }

            do {
                try self.audioEngine.start(
                    inputSampleRate: VoiceProtocolCodec.inputSampleRate(for: config.protocolKind),
                    onCapturedPCM: { [weak self] base64PCM in
                        Task { @MainActor in
                            guard let self, let current = self.activeCall, current.callId == callId else { return }
                            if let payload = current.appendAudio(base64PCM) {
                                self.sendJSON(payload)
                            }
                        }
                    },
                    onInterrupted: { [weak self] in
                        Task { @MainActor in
                            self?.endCall(expectedCallId: callId, reason: "系统中断了音频，通话已结束。")
                        }
                    }
                )
            } catch {
                self.audioEngine.stop()
                call.reject("无法启动麦克风：\(error.localizedDescription)", "unavailable")
                return
            }

            let delegate = VoiceSocketOpenDelegate()
            delegate.onOpen = { [weak self] in
                Task { @MainActor in
                    guard let self, let current = self.activeCall, current.callId == callId else { return }
                    self.apply(current.onSocketOpen(), for: callId)
                }
            }
            let session = URLSession(configuration: .default, delegate: delegate, delegateQueue: nil)
            var request = URLRequest(url: wsURL)
            if !isGemini {
                request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
            }
            let task = session.webSocketTask(with: request)

            self.activeCall = machine
            self.socketDelegate = delegate
            self.urlSession = session
            self.socket = task
            task.resume()

            self.connectTimeoutTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 20_000_000_000)
                guard let self, let current = self.activeCall, current.callId == callId, !current.isLive else { return }
                self.endCall(expectedCallId: callId, reason: "连接 \(config.label) 超时，请检查网络和接口地址。")
            }

            self.listenLoop(
                callId: callId,
                task: task,
                wireProtocol: config.protocolKind.wireProtocol,
                label: config.label,
                model: config.model
            )
            call.resolve([
                "callId": callId,
                "label": "\(config.label) · \(config.model)",
            ])
        }
    }

    @objc nonisolated func answer(_ call: CAPPluginCall) {
        let callId = call.getString("callId") ?? ""
        let askId = call.getString("askId") ?? ""
        let text = call.getString("text") ?? ""
        Task { @MainActor in
            if let current = self.activeCall, current.callId == callId {
                self.apply(current.answer(askId: askId, text: text), for: callId)
            }
            call.resolve()
        }
    }

    @objc nonisolated func setMuted(_ call: CAPPluginCall) {
        let callId = call.getString("callId") ?? ""
        let muted = call.getBool("muted") ?? false
        Task { @MainActor in
            if let current = self.activeCall, current.callId == callId {
                self.audioEngine.setMuted(muted)
            }
            call.resolve()
        }
    }

    @objc nonisolated func stop(_ call: CAPPluginCall) {
        let callId = call.getString("callId") ?? ""
        Task { @MainActor in
            self.endCall(expectedCallId: callId.isEmpty ? nil : callId, reason: nil)
            call.resolve()
        }
    }

    @objc private nonisolated func enteredBackground() {
        Task { @MainActor in
            if let current = self.activeCall, !current.isLive {
                self.endCall(expectedCallId: current.callId, reason: nil)
            }
        }
    }

    private func listenLoop(
        callId: String,
        task: URLSessionWebSocketTask,
        wireProtocol: VoiceWireProtocol,
        label: String,
        model: String
    ) {
        task.receive { [weak self] result in
            Task { @MainActor in
                guard let self, let current = self.activeCall, current.callId == callId else { return }
                switch result {
                case .success(let message):
                    let data: Data?
                    switch message {
                    case .string(let text): data = text.data(using: .utf8)
                    case .data(let raw): data = raw
                    @unknown default: data = nil
                    }
                    if let data {
                        for signal in VoiceProtocolCodec.parseServerEvents(data, wireProtocol: wireProtocol) {
                            guard self.activeCall?.callId == callId else { break }
                            self.apply(current.receive(signal), for: callId)
                        }
                    }
                    if self.activeCall?.callId == callId {
                        self.listenLoop(callId: callId, task: task, wireProtocol: wireProtocol, label: label, model: model)
                    }
                case .failure(let error):
                    let httpStatus = (task.response as? HTTPURLResponse)?.statusCode
                    let reason: String
                    if current.isLive {
                        reason = "\(label) 结束了通话：\(current.clean(error.localizedDescription))"
                    } else if httpStatus == 401 || httpStatus == 403 {
                        reason = "\(label) 拒绝了 API Key（\(httpStatus ?? 401)），请检查密钥与模型 \(model) 权限。"
                    } else if httpStatus == 404 {
                        reason = "\(label) 地址没有实时语音接口（404），请检查地址和模型名称。"
                    } else if httpStatus == 429 {
                        reason = "\(label) 请求过多或额度不足（429）。"
                    } else {
                        reason = "连不上 \(label)：\(current.clean(error.localizedDescription))"
                    }
                    self.endCall(expectedCallId: callId, reason: reason)
                }
            }
        }
    }

    private func apply(_ effects: [VoiceMachineEffect], for callId: String) {
        for effect in effects {
            guard activeCall?.callId == callId else { return }
            switch effect {
            case .sendJSON(let payload):
                sendJSON(payload)
            case .emitClientEvent(let payload):
                notifyListeners("voiceEvent", data: payload)
            case .playAudio(let itemId, let base64PCM):
                audioEngine.play(itemId: itemId, base64PCM: base64PCM)
            case .interruptAudio:
                if let cut = audioEngine.interrupt(),
                   let truncate = activeCall?.handleInterrupted(itemId: cut.itemId, playedMs: cut.playedMs) {
                    sendJSON(truncate)
                }
            case .scheduleSettleOffer:
                settleTask?.cancel()
                settleTask = Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: 3_000_000_000)
                    guard let self, let current = self.activeCall, current.callId == callId else { return }
                    self.apply(current.offerEffects(), for: callId)
                }
            case .endCall(let reason):
                endCall(expectedCallId: callId, reason: reason)
            }
        }
    }

    private func sendJSON(_ payload: [String: Any]) {
        guard let text = VoiceProtocolCodec.encodeJSON(payload), let socket else { return }
        socket.send(.string(text)) { _ in }
    }

    private func endCall(expectedCallId: String?, reason: String?) {
        guard let current = activeCall else { return }
        if let expectedCallId, current.callId != expectedCallId { return }
        activeCall = nil
        connectTimeoutTask?.cancel()
        connectTimeoutTask = nil
        settleTask?.cancel()
        settleTask = nil
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        socketDelegate = nil
        urlSession?.invalidateAndCancel()
        urlSession = nil
        audioEngine.stop()

        let event: [String: Any] = ["callId": current.callId, "type": "ended", "reason": reason ?? NSNull()]
        notifyListeners("voiceEvent", data: event)
    }
}
