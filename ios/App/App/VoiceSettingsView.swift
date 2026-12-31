// Native SwiftUI configuration sheet for Bailian (Qwen-Omni-Realtime) and
// OpenAI Realtime voice. API keys are written directly to the iOS Keychain
// and never cross the Capacitor WebView bridge.
import SwiftUI

enum VoiceConfigStore {
    private static let defaultsKey = "flybots.voice.config.v1"

    static func keyAccount(for protocolKind: VoiceProtocolKind) -> String {
        "voice-realtime-api-key-\(protocolKind.rawValue)"
    }

    static func loadConfig() -> VoiceConfig {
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

    static func loadAPIKey(for protocolKind: VoiceProtocolKind) -> String? {
        guard let value = try? KeychainStore.shared.string(for: keyAccount(for: protocolKind)) else {
            return nil
        }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    static func saveAPIKey(_ key: String, for protocolKind: VoiceProtocolKind) throws {
        try KeychainStore.shared.set(key, for: keyAccount(for: protocolKind))
    }

    static func removeAPIKey(for protocolKind: VoiceProtocolKind) throws {
        try KeychainStore.shared.remove(keyAccount(for: protocolKind))
    }

    static func statusPayload() -> [String: Any] {
        let config = loadConfig()
        let hasKey = loadAPIKey(for: config.protocolKind) != nil
        return [
            "configured": hasKey,
            "label": hasKey ? "\(config.label) · \(config.model)" : config.label,
            "protocol": config.protocolKind.rawValue,
            "model": config.model,
            "voice": config.voice,
        ]
    }
}

struct VoiceSettingsView: View {
    let initial: VoiceConfig
    let onFinish: (Bool) -> Void

    @State private var protocolKind: VoiceProtocolKind
    @State private var model: String
    @State private var voice: String
    @State private var url: String
    @State private var apiKey = ""
    @State private var hasStoredKey: Bool
    @State private var errorText: String?

    init(initial: VoiceConfig, onFinish: @escaping (Bool) -> Void) {
        self.initial = initial
        self.onFinish = onFinish
        _protocolKind = State(initialValue: initial.protocolKind)
        _model = State(initialValue: initial.model)
        _voice = State(initialValue: initial.voice)
        _url = State(initialValue: initial.url)
        _hasStoredKey = State(initialValue: VoiceConfigStore.loadAPIKey(for: initial.protocolKind) != nil)
    }

    var body: some View {
        NavigationView {
            Form {
                Section(header: Text("服务商")) {
                    Picker("服务商", selection: $protocolKind) {
                        ForEach(VoiceProtocolKind.allCases) { kind in
                            Text(kind.displayName).tag(kind)
                        }
                    }
                    .pickerStyle(.segmented)
                    .onChange(of: protocolKind) { _, next in
                        url = next.defaultURL
                        model = next.defaultModel
                        voice = next.defaultVoice
                        apiKey = ""
                        hasStoredKey = VoiceConfigStore.loadAPIKey(for: next) != nil
                        errorText = nil
                    }
                }

                Section(header: Text("模型与音色")) {
                    HStack {
                        TextField("模型名称", text: $model)
                            .autocapitalization(.none)
                            .disableAutocorrection(true)
                        Menu {
                            ForEach(protocolKind.presetModels, id: \.self) { preset in
                                Button(preset) { model = preset }
                            }
                        } label: {
                            Image(systemName: "chevron.down.circle")
                        }
                    }

                    HStack {
                        TextField("音色", text: $voice)
                            .autocapitalization(.none)
                            .disableAutocorrection(true)
                        Menu {
                            ForEach(protocolKind.presetVoices, id: \.self) { preset in
                                Button(preset) { voice = preset }
                            }
                        } label: {
                            Image(systemName: "chevron.down.circle")
                        }
                    }
                }

                Section(header: Text("接口地址"), footer: Text(protocolKind.urlHint)) {
                    TextField(protocolKind.defaultURL, text: $url)
                        .keyboardType(.URL)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                }

                Section(
                    header: Text("API Key"),
                    footer: Text("密钥只保存在本机 iOS 钥匙串，不会进入 WebView 或发给远端 Bot。")
                ) {
                    SecureField(hasStoredKey ? "已保存密钥，输入可替换" : "sk-...", text: $apiKey)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                    if hasStoredKey {
                        Button(role: .destructive) {
                            do {
                                try VoiceConfigStore.removeAPIKey(for: protocolKind)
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

    private func save() {
        errorText = nil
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
                try VoiceConfigStore.saveAPIKey(trimmedKey, for: protocolKind)
                hasStoredKey = true
            } catch {
                errorText = "无法保存密钥到钥匙串，请解锁设备后重试。"
                return
            }
        } else if !hasStoredKey {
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
