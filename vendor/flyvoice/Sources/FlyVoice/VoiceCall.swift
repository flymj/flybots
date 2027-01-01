#if os(iOS)
import AVFoundation
import Combine
import Foundation
import UIKit

/// A startup failure with a stable code for hosts that expose a native bridge.
public struct VoiceCallError: LocalizedError {
    public let code: String
    public let message: String
    public var errorDescription: String? { message }

    fileprivate init(_ code: String, _ message: String) {
        self.code = code
        self.message = message
    }
}

/// Own one call for the lifetime of the conversation that receives its transcripts.
/// Stop it when the conversation closes. A completed host request can outlive the
/// call, but its answer can never be read into a different conversation.
@MainActor
public final class VoiceCall: ObservableObject {
    @Published public private(set) var connecting = false
    @Published public private(set) var live = false
    @Published public private(set) var muted = false
    @Published public private(set) var notice = ""
    @Published public private(set) var caption = ""
    public var active: Bool { connecting || live }

    private let applicationName: String
    private var pendingStart: UUID?
    private var activeCall: VoiceCallMachine?
    private var onEvent: (@MainActor ([String: Any]) -> Void)?
    private var socket: URLSessionWebSocketTask?
    private let audioEngine = VoiceAudioEngine()
    private var urlSession: URLSession?
    private var connectTimeoutTask: Task<Void, Never>?
    private var settleTask: Task<Void, Never>?

    public init(applicationName: String? = nil) {
        self.applicationName = applicationName
            ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String
            ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String
            ?? "此应用"
    }

    deinit {
        connectTimeoutTask?.cancel()
        settleTask?.cancel()
        urlSession?.invalidateAndCancel()
        audioEngine.stop()
    }

    /// Each accepted utterance is delivered once. Return the text to speak,
    /// or nil to leave the result in the host. Startup failures appear in notice.
    public func start(
        agent: String,
        recap: String = "",
        submit: @escaping @MainActor (String) async -> String?
    ) async {
        guard !active else { return }
        do {
            _ = try await startBridged(agent: agent, recap: recap) { [weak self] event in
                guard event["type"] as? String == "ask",
                      let callId = event["callId"] as? String,
                      let askId = event["askId"] as? String,
                      let text = event["text"] as? String else { return }
                Task { @MainActor [weak self] in
                    guard self?.activeCall?.callId == callId else { return }
                    if let reply = await submit(text) {
                        self?.answer(callId: callId, askId: askId, text: reply)
                    }
                }
            }
        } catch let error as VoiceCallError where error.code == "cancelled" {
            // The host stopped this attempt while iOS was asking for permission.
        } catch {
            notice = error.localizedDescription
        }
    }

    /// For hosts with a separate message loop. Deliver live, heard, ask, spoken,
    /// notice and ended events to the host. Reply to each ask with answer(...).
    /// Raw microphone samples, the service address and API keys stay native.
    public func startBridged(
        agent: String,
        recap: String = "",
        onEvent: @escaping @MainActor ([String: Any]) -> Void
    ) async throws -> (callId: String, label: String) {
        guard !active, activeCall == nil, pendingStart == nil else {
            throw VoiceCallError("conversation_busy", "已经有一个语音通话了，请先挂断。")
        }
        notice = ""
        caption = ""
        muted = false
        let config = VoiceConfigStore.loadConfig()
        guard case .success(let endpoint) = VoiceConfig.validateURL(config.url, protocolKind: config.protocolKind),
              endpoint == config.url else {
            throw VoiceCallError("invalid_request", "请在实时语音设置中检查接口地址。")
        }
        guard let apiKey = VoiceConfigStore.loadAPIKey(for: config.protocolKind, url: config.url) else {
            throw VoiceCallError("invalid_request", "还没有配置 \(config.label) API Key。")
        }
        if let problem = VoiceConfig.validateModel(url: config.url, model: config.model) {
            throw VoiceCallError("invalid_request", problem)
        }

        let token = UUID()
        pendingStart = token
        connecting = true
        defer {
            if pendingStart == token {
                pendingStart = nil
                if activeCall == nil { connecting = false }
            }
        }
        let granted = await AVAudioApplication.requestRecordPermission()
        guard self.pendingStart == token, self.activeCall == nil, !Task.isCancelled,
              UIApplication.shared.applicationState != .background else {
            throw VoiceCallError("cancelled", "通话请求已失效，请重新发起。")
        }
        guard VoiceConfigStore.loadConfig() == config,
              VoiceConfigStore.loadAPIKey(for: config.protocolKind, url: config.url) == apiKey else {
            notice = "语音服务设置已变更，请重新开始通话。"
            throw VoiceCallError("cancelled", notice)
        }
        guard granted else {
            throw VoiceCallError("not_granted", "请在 iOS 设置中允许 \(applicationName) 使用麦克风。")
        }

        let callId = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        let instructions = VoiceProtocolCodec.instructions(agentName: String(agent.prefix(200)), recap: String(recap.prefix(8_000)))
        let machine = VoiceCallMachine(callId: callId, config: config, instructions: instructions, apiKey: apiKey)
        let isGemini = config.protocolKind.wireProtocol == .gemini
        guard var components = URLComponents(string: config.url) else {
            throw VoiceCallError("invalid_request", "接口地址无效。")
        }
        components.queryItems = isGemini
            ? [URLQueryItem(name: "key", value: apiKey)]
            : [URLQueryItem(name: "model", value: config.model)]
        guard let wsURL = components.url else {
            throw VoiceCallError("invalid_request", "无法构造实时语音连接地址。")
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
            throw VoiceCallError("unavailable", "无法启动麦克风：\(error.localizedDescription)")
        }

        let delegate = VoiceNetworkDelegate()
        delegate.onOpen = { [weak self] in
            Task { @MainActor in
                guard let self, let current = self.activeCall, current.callId == callId else { return }
                self.apply(current.onSocketOpen(), for: callId)
            }
        }
        let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
        var request = URLRequest(url: wsURL)
        if !isGemini {
            request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
        }
        let task = session.webSocketTask(with: request)

        self.activeCall = machine
        self.onEvent = onEvent
        self.urlSession = session
        self.socket = task
        task.resume()

        self.connectTimeoutTask = Task { @MainActor [weak self] in
            do { try await Task.sleep(nanoseconds: 20_000_000_000) } catch { return }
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
        return (callId, "\(config.label) · \(config.model)")
    }

    public func answer(callId: String, askId: String, text: String) {
        guard let current = activeCall, current.callId == callId else { return }
        apply(current.answer(askId: askId, text: text), for: callId)
    }

    public func setMuted(_ value: Bool, callId: String? = nil) {
        guard let current = activeCall, callId == nil || current.callId == callId else { return }
        audioEngine.setMuted(value)
        muted = value
    }

    public func toggleMute() {
        setMuted(!muted)
    }

    /// An unscoped stop also withdraws any in-flight microphone permission request.
    public func stop(callId: String? = nil) {
        if callId == nil {
            pendingStart = nil
            connecting = false
        }
        endCall(expectedCallId: callId, reason: nil)
    }

    private func receiveEvent(_ event: [String: Any]) {
        switch event["type"] as? String {
        case "live":
            live = true
            connecting = false
            connectTimeoutTask?.cancel()
            connectTimeoutTask = nil
        case "notice":
            notice = event["message"] as? String ?? ""
        case "heard":
            caption = event["final"] as? Bool == true ? "" : (event["text"] as? String ?? "")
        case "ask":
            caption = ""
        default:
            break
        }
        onEvent?(event)
    }

    private func listenLoop(
        callId: String,
        task: URLSessionWebSocketTask,
        wireProtocol: VoiceWireProtocol,
        label: String,
        model: String
    ) {
        Task { @MainActor [weak self] in
            while self?.activeCall?.callId == callId {
                do {
                    let message = try await task.receive()
                    guard let self, let current = self.activeCall, current.callId == callId else { return }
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
                } catch {
                    guard let self, let current = self.activeCall, current.callId == callId else { return }
                    let httpStatus = (task.response as? HTTPURLResponse)?.statusCode
                    let reason: String
                    if current.isLive {
                        reason = "\(label) 结束了通话：\(current.clean(error.localizedDescription))"
                    } else if let httpStatus, (300...399).contains(httpStatus) {
                        reason = "已拒绝实时语音接口重定向，请检查服务商和接口地址。"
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
                    return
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
                receiveEvent(payload)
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
                    do { try await Task.sleep(nanoseconds: 3_000_000_000) }
                    catch { return }
                    guard let self, let current = self.activeCall, current.callId == callId else { return }
                    self.apply(current.offerEffects(), for: callId)
                }
            case .endCall(let reason):
                endCall(expectedCallId: callId, reason: reason)
            }
        }
    }

    private func sendJSON(_ payload: [String: Any]) {
        guard let callId = activeCall?.callId else { return }
        guard let text = VoiceProtocolCodec.encodeJSON(payload), let socket else {
            endCall(expectedCallId: callId, reason: "无法发送语音数据，请重新发起通话。")
            return
        }
        let failed: @MainActor @Sendable () -> Void = { [weak self] in
            self?.endCall(expectedCallId: callId, reason: "发送语音数据失败，请检查网络后重试。")
        }
        socket.send(.string(text)) { error in
            guard error != nil else { return }
            Task { @MainActor in failed() }
        }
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
        urlSession?.invalidateAndCancel()
        urlSession = nil
        audioEngine.stop()

        live = false
        connecting = false
        muted = false
        notice = reason ?? ""
        caption = ""
        let handler = onEvent
        onEvent = nil
        handler?(["callId": current.callId, "type": "ended", "reason": reason ?? NSNull()])
    }
}
#endif
