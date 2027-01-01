// Native SwiftUI configuration sheet for Bailian (Token Plan / Pay-as-you-go),
// OpenAI Realtime, and Google Gemini Live voice. API keys live only in the iOS
// Keychain and never cross a host bridge.
import CryptoKit
import Foundation
#if os(iOS)
import SwiftUI
#endif

/// A model list may carry a bearer token and the WebSocket handshake can carry a key in its URL.
final class VoiceNetworkDelegate: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
    static let models = URLSession(configuration: .ephemeral, delegate: VoiceNetworkDelegate(), delegateQueue: nil)
    var onOpen: (@Sendable () -> Void)?

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        onOpen?()
    }
}

public enum VoiceConfigStore {
    private static let prefix = Bundle.main.object(forInfoDictionaryKey: "FlyVoiceSettingsPrefix") as? String
        ?? (Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String)?.lowercased() ?? "flyvoice"
    private static let defaultsKey = prefix + ".voice.config.v1"
    private static let discoveredKey = prefix + ".voice.discovered_models.v1"

    public static func hasKey(for config: VoiceConfig) -> Bool {
        loadAPIKey(for: config.protocolKind, url: config.url) != nil
    }

    // All callers supply the normalized WebSocket URL. Legacy keys had no
    // destination recorded, so they must never be sent to the current address.
    static func keyAccount(for protocolKind: VoiceProtocolKind, url: String) -> String {
        let endpoint = SHA256.hash(data: Data(url.utf8)).map { String(format: "%02x", $0) }.joined()
        return "voice-realtime-api-key-\(protocolKind.rawValue)-\(endpoint)"
    }

    public static func loadConfig() -> VoiceConfig {
        guard let data = UserDefaults.standard.data(forKey: defaultsKey),
              let config = try? JSONDecoder().decode(VoiceConfig.self, from: data) else {
            return .defaults
        }
        return config
    }

    static func saveConfig(_ config: VoiceConfig) throws {
        let data = try JSONEncoder().encode(config)
        UserDefaults.standard.set(data, forKey: defaultsKey)
    }

    static func loadDiscoveredModels(for protocolKind: VoiceProtocolKind, url: String) -> [String] {
        guard let data = UserDefaults.standard.data(forKey: discoveredKey),
              let map = try? JSONDecoder().decode([String: [String]].self, from: data) else {
            return []
        }
        return map[keyAccount(for: protocolKind, url: url)] ?? []
    }

    static func saveDiscoveredModels(_ models: [String], for protocolKind: VoiceProtocolKind, url: String) {
        var map: [String: [String]] = [:]
        if let data = UserDefaults.standard.data(forKey: discoveredKey),
           let existing = try? JSONDecoder().decode([String: [String]].self, from: data) {
            map = existing
        }
        map[keyAccount(for: protocolKind, url: url)] = models
        if let encoded = try? JSONEncoder().encode(map) {
            UserDefaults.standard.set(encoded, forKey: discoveredKey)
        }
    }

    static func loadAPIKey(for protocolKind: VoiceProtocolKind, url: String) -> String? {
        guard let value = try? KeychainStore.shared.string(for: keyAccount(for: protocolKind, url: url)) else {
            return nil
        }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    static func saveAPIKey(_ key: String, for protocolKind: VoiceProtocolKind, url: String) throws {
        try KeychainStore.shared.set(key, for: keyAccount(for: protocolKind, url: url))
    }

    static func removeAPIKey(for protocolKind: VoiceProtocolKind, url: String) throws {
        try KeychainStore.shared.remove(keyAccount(for: protocolKind, url: url))
    }

    public static func statusPayload() -> [String: Any] {
        let config = loadConfig()
        let hasKey = loadAPIKey(for: config.protocolKind, url: config.url) != nil
        return [
            "configured": hasKey,
            "label": hasKey ? "\(config.label) · \(config.model)" : config.label,
            "protocol": config.protocolKind.rawValue,
            "model": config.model,
            "voice": config.voice,
        ]
    }
}

#if os(iOS)
private let customOptionValue = "__custom__"

public struct VoiceSettingsView: View {
    let initial: VoiceConfig
    let onFinish: (Bool) -> Void

    @State private var protocolKind: VoiceProtocolKind
    @State private var model: String
    @State private var customModel: Bool
    @State private var voice: String
    @State private var customVoice: Bool
    @State private var url: String
    @State private var apiKey = ""
    @State private var hasStoredKey: Bool
    @State private var discoveredModels: [String]
    @State private var refreshing = false
    @State private var noticeText: String?
    @State private var errorText: String?

    public init(initial: VoiceConfig, onFinish: @escaping (Bool) -> Void) {
        self.initial = initial
        self.onFinish = onFinish
        let discovered = VoiceConfigStore.loadDiscoveredModels(for: initial.protocolKind, url: initial.url)
        let mergedModels = VoiceProtocolCodec.mergeModels(discovered: discovered, defaults: initial.protocolKind.presetModels)
        _protocolKind = State(initialValue: initial.protocolKind)
        _model = State(initialValue: initial.model)
        _customModel = State(initialValue: !mergedModels.contains(initial.model))
        _voice = State(initialValue: initial.voice)
        _customVoice = State(initialValue: !initial.protocolKind.presetVoices.contains(initial.voice))
        _url = State(initialValue: initial.url)
        _hasStoredKey = State(initialValue: VoiceConfigStore.loadAPIKey(for: initial.protocolKind, url: initial.url) != nil)
        _discoveredModels = State(initialValue: discovered)
    }

    private func changeEndpoint(_ endpoint: String) {
        apiKey = ""
        url = endpoint
        hasStoredKey = false
        discoveredModels = []
        noticeText = nil
        errorText = nil
        guard case .success(let normalized) = VoiceConfig.validateURL(endpoint, protocolKind: protocolKind) else { return }
        hasStoredKey = VoiceConfigStore.loadAPIKey(for: protocolKind, url: normalized) != nil
        discoveredModels = VoiceConfigStore.loadDiscoveredModels(for: protocolKind, url: normalized)
    }

    private var availableModels: [String] {
        VoiceProtocolCodec.mergeModels(discovered: discoveredModels, defaults: protocolKind.presetModels)
    }

    private var modelPickerBinding: Binding<String> {
        Binding(
            get: { (!customModel && availableModels.contains(model)) ? model : customOptionValue },
            set: { next in
                if next == customOptionValue {
                    customModel = true
                } else {
                    customModel = false
                    model = next
                }
            }
        )
    }

    private var voicePickerBinding: Binding<String> {
        Binding(
            get: { (!customVoice && protocolKind.presetVoices.contains(voice)) ? voice : customOptionValue },
            set: { next in
                if next == customOptionValue {
                    customVoice = true
                } else {
                    customVoice = false
                    voice = next
                }
            }
        )
    }

    public var body: some View {
        NavigationView {
            Form {
                Section(header: Text("服务商")) {
                    Picker("服务商", selection: $protocolKind) {
                        ForEach(VoiceProtocolKind.allCases) { kind in
                            Text(kind.displayName).tag(kind)
                        }
                    }
                    .pickerStyle(.menu)
                    .onChange(of: protocolKind) { _, next in
                        changeEndpoint(next.defaultURL)
                        model = next.defaultModel
                        customModel = false
                        voice = next.defaultVoice
                        customVoice = false
                    }
                }

                Section(header: Text("模型与音色")) {
                    Picker("模型", selection: modelPickerBinding) {
                        ForEach(availableModels, id: \.self) { item in
                            Text(item).tag(item)
                        }
                        Text("自定义模型…").tag(customOptionValue)
                    }
                    if customModel || !availableModels.contains(model) {
                        TextField("输入模型名称", text: $model)
                            .autocapitalization(.none)
                            .disableAutocorrection(true)
                    }
                    Button {
                        Task { await refreshModels() }
                    } label: {
                        HStack {
                            Image(systemName: "arrow.clockwise")
                            Text(refreshing ? "刷新中…" : "刷新模型")
                        }
                    }
                    .disabled(refreshing)

                    Picker("音色", selection: voicePickerBinding) {
                        ForEach(protocolKind.presetVoices, id: \.self) { item in
                            Text(item).tag(item)
                        }
                        Text("自定义音色…").tag(customOptionValue)
                    }
                    if customVoice || !protocolKind.presetVoices.contains(voice) {
                        TextField("输入音色名称", text: $voice)
                            .autocapitalization(.none)
                            .disableAutocorrection(true)
                    }
                }

                Section(header: Text("接口地址"), footer: Text(protocolKind.urlHint)) {
                    TextField(protocolKind.defaultURL, text: Binding(get: { url }, set: { changeEndpoint($0) }))
                        .keyboardType(.URL)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                }

                Section(
                    header: Text("API Key"),
                    footer: Text("密钥按服务商和接口地址分别保存在本机钥匙串。更换地址或从旧版升级后，请重新输入该地址对应的密钥。")
                ) {
                    SecureField(hasStoredKey ? "已保存密钥，输入可替换" : protocolKind.keyPlaceholder, text: $apiKey)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                    if hasStoredKey {
                        Button(role: .destructive) {
                            do {
                                let normalized = try VoiceConfig.validateURL(url, protocolKind: protocolKind).get()
                                try VoiceConfigStore.removeAPIKey(for: protocolKind, url: normalized)
                                hasStoredKey = false
                                apiKey = ""
                            } catch {
                                errorText = "无法清除密钥，请解锁设备后重试。"
                            }
                        } label: {
                            Text("清除已保存密钥")
                        }
                    }
                }

                if let noticeText {
                    Section {
                        Text(noticeText).foregroundColor(.secondary)
                    }
                }

                if let errorText {
                    Section {
                        Text(errorText).foregroundColor(.red)
                    }
                }
            }
            .navigationTitle("实时语音")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { onFinish(false) }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { save() }
                }
            }
        }
    }

    @MainActor
    private func refreshModels() async {
        errorText = nil
        noticeText = nil
        let validatedURL: String
        switch VoiceConfig.validateURL(url, protocolKind: protocolKind) {
        case .success(let normalized): validatedURL = normalized
        case .failure(let error):
            errorText = error.message
            return
        }
        let keyCandidate = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        let activeKey = !keyCandidate.isEmpty ? keyCandidate : (VoiceConfigStore.loadAPIKey(for: protocolKind, url: validatedURL) ?? "")
        guard !activeKey.isEmpty else {
            errorText = "请先填写或保存 API Key，再刷新模型。"
            return
        }
        guard let request = protocolKind.modelsListRequest(wsURL: validatedURL, apiKey: activeKey) else {
            errorText = "无法构造模型列表请求地址。"
            return
        }
        let requestedKind = protocolKind
        let requestedEndpoint = url
        refreshing = true
        defer { refreshing = false }
        do {
            let (data, response) = try await VoiceNetworkDelegate.models.data(for: request)
            guard protocolKind == requestedKind, url == requestedEndpoint else { return }
            if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                errorText = "获取模型列表失败（HTTP \(http.statusCode)）。"
                return
            }
            let found = VoiceProtocolCodec.parseRealtimeModels(wireProtocol: protocolKind.wireProtocol, data: data)
            discoveredModels = found
            VoiceConfigStore.saveDiscoveredModels(found, for: protocolKind, url: validatedURL)
            let merged = VoiceProtocolCodec.mergeModels(discovered: found, defaults: protocolKind.presetModels)
            if model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let first = merged.first {
                model = first
                customModel = false
            }
            noticeText = found.isEmpty
                ? "接口可连通，未发现额外实时语音模型，已保留内置列表。"
                : "已刷新，获取到 \(found.count) 个实时语音模型。"
        } catch {
            guard protocolKind == requestedKind, url == requestedEndpoint else { return }
            errorText = "刷新模型失败，请检查网络和接口地址后重试。"
        }
    }

    private func save() {
        errorText = nil
        noticeText = nil
        let validatedURL: String
        switch VoiceConfig.validateURL(url, protocolKind: protocolKind) {
        case .success(let normalized):
            validatedURL = normalized
        case .failure(let error):
            errorText = error.message
            return
        }

        let trimmedModel = model.trimmingCharacters(in: .whitespacesAndNewlines)
        if let problem = VoiceConfig.validateModel(url: validatedURL, model: trimmedModel) {
            errorText = problem
            return
        }

        let trimmedVoice = voice.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedVoice.isEmpty else {
            errorText = "请填写音色名称。"
            return
        }

        let trimmedKey = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedKey.isEmpty {
            let validChars = trimmedKey.unicodeScalars.allSatisfy { $0.value >= 0x21 && $0.value <= 0x7e }
            guard validChars && trimmedKey.count <= 1_000 else {
                errorText = "密钥里有空格或不可见字符，请重新复制。"
                return
            }
            do {
                try VoiceConfigStore.saveAPIKey(trimmedKey, for: protocolKind, url: validatedURL)
                hasStoredKey = true
            } catch {
                errorText = "无法保存密钥到钥匙串，请解锁设备后重试。"
                return
            }
        } else if VoiceConfigStore.loadAPIKey(for: protocolKind, url: validatedURL) == nil {
            errorText = "请输入 \(protocolKind.displayName) API Key。"
            return
        }

        let next = VoiceConfig(
            protocolKind: protocolKind,
            label: protocolKind.displayName,
            url: validatedURL,
            model: trimmedModel,
            voice: trimmedVoice
        )
        do {
            try VoiceConfigStore.saveConfig(next)
            onFinish(true)
        } catch {
            errorText = "无法保存设置，请重试。"
        }
    }
}
#endif
