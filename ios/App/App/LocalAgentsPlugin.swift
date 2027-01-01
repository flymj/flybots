import Capacitor
import Foundation
import SwiftUI

private func localProblem(_ error: Error) -> String {
    if let failure = error as? LocalAgentError { return failure.message }
    if let failure = error as? KeychainStore.KeychainFailure { return failure.message }
    if error is CancellationError || (error as? URLError)?.code == .cancelled { return "已停止接收回复。" }
    if (error as? URLError)?.code == .timedOut { return "模型响应超时，请稍后重试。" }
    return "无法连接模型服务，请检查网络或稍后重试。"
}

private enum LocalEditor: String {
    case provider, create, edit
}

// Provider credentials are edited only in this sheet. An existing agent's
// provider is fixed so editing cannot silently forward history elsewhere.
private struct LocalAgentSheet: View {
    let mode: LocalEditor
    let original: LocalAgent?
    let library: LocalLibrary
    let finish: (UUID?) -> Void
    @State private var provider: LocalProvider
    @State private var model: String
    @State private var name: String
    @State private var instructions: String
    @State private var key = ""
    @State private var stored = false
    @State private var error: String?
    @State private var confirmDelete = false
    @State private var confirmClear = false
    @State private var confirmKey = false

    init(mode: LocalEditor, original: LocalAgent?, library: LocalLibrary, finish: @escaping (UUID?) -> Void) {
        self.mode = mode
        self.original = original
        self.library = library
        self.finish = finish
        let selected = original?.provider ?? LocalProvider.allCases.first { library.models[$0.rawValue] != nil } ?? .bailian
        _provider = State(initialValue: selected)
        _model = State(initialValue: original?.model ?? library.models[selected.rawValue] ?? selected.preset.model)
        _name = State(initialValue: original?.name ?? "")
        _instructions = State(initialValue: original?.instructions ?? "")
    }

    private func readKeyState() {
        do {
            stored = try KeychainStore.shared.string(for: provider.account) != nil
        } catch {
            stored = false
            self.error = localProblem(error)
        }
    }

    private func save() {
        do {
            let chosen = model.trimmingCharacters(in: .whitespacesAndNewlines)
            try LocalAgent.checkModel(chosen)
            var updated = try LocalLibrary.load()
            var selected: UUID?
            if mode != .provider {
                if let original { _ = try updated.agent(original.id) }
                let agent = LocalAgent(id: original?.id ?? UUID(), name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                                       provider: provider, model: chosen,
                                       instructions: instructions.trimmingCharacters(in: .whitespacesAndNewlines))
                try updated.save(agent)
                selected = agent.id
            }
            if mode == .provider || updated.models[provider.rawValue] == nil {
                updated.models[provider.rawValue] = chosen
            }
            let typed = key.trimmingCharacters(in: .whitespacesAndNewlines)
            if typed.isEmpty {
                guard let saved = try KeychainStore.shared.string(for: provider.account) else {
                    throw LocalAgentError("请填写 \(provider.preset.name) API Key。")
                }
                try provider.validate(key: saved)
            } else {
                try provider.validate(key: typed)
                try KeychainStore.shared.set(typed, for: provider.account)
                key = ""
                stored = true
            }
            try updated.write()
            finish(selected)
        } catch { self.error = localProblem(error) }
    }

    private func removeData(delete: Bool) {
        guard let original else { return }
        do {
            var updated = try LocalLibrary.load()
            if delete { updated.agents.removeAll { $0.id == original.id } }
            else if let index = updated.agents.firstIndex(where: { $0.id == original.id }) {
                updated.agents[index].history = []
            }
            try updated.write()
            finish(delete ? nil : original.id)
        } catch { self.error = localProblem(error) }
    }

    var body: some View {
        NavigationStack {
            Form {
                if mode != .provider {
                    Section("本机助手") {
                        TextField("名称", text: $name)
                        TextField("角色说明（可选）", text: $instructions, axis: .vertical)
                            .lineLimit(3...8)
                    }
                }
                Section {
                    Picker("服务商", selection: $provider) {
                        ForEach(LocalProvider.allCases, id: \.rawValue) { item in
                            Text(item.preset.name).tag(item)
                        }
                    }
                    .disabled(original != nil)
                    .onChange(of: provider) { _, value in
                        key = ""
                        error = nil
                        model = library.models[value.rawValue] ?? value.preset.model
                        readKeyState()
                    }
                    TextField("模型 ID", text: $model)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    if mode == .provider {
                        Button("恢复推荐模型") { model = provider.preset.model }
                    }
                } header: {
                    Text(mode == .provider ? "新助手默认模型" : "对话模型")
                } footer: {
                    Text(provider.preset.base)
                    if provider == .kimiCode { Text("请确认套餐允许 Flybots 调用 Kimi Code。") }
                    if original != nil { Text("如需更换服务商，请新建助手，避免将历史发送给其他服务商。") }
                }
                Section {
                    SecureField(stored ? "已保存，输入新密钥可替换" : (provider == .bailian ? "sk-sp-…" : "API Key"), text: $key)
                        .id(provider)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    if stored && mode == .provider {
                        Button("移除密钥", role: .destructive) { confirmKey = true }
                            .confirmationDialog("所有使用此服务商的助手都将暂停发送，直到你重新配置密钥。", isPresented: $confirmKey, titleVisibility: .visible) {
                                Button("移除密钥", role: .destructive) {
                                    do {
                                        try KeychainStore.shared.remove(provider.account)
                                        stored = false
                                        key = ""
                                        error = nil
                                    } catch { self.error = localProblem(error) }
                                }
                            }
                    }
                } header: {
                    Text("API Key")
                } footer: {
                    Text("此服务商的所有本机助手共用一个密钥，保存在本机钥匙串。语音通话单独配置。")
                    Text("对话保存在本机。发送时会向所选服务商提交角色说明、问题和最近最多 16 轮对话。")
                }
                if original != nil {
                    Section {
                        Button("清空对话", role: .destructive) { confirmClear = true }
                            .confirmationDialog("永久清除此助手在本机的聊天记录？", isPresented: $confirmClear, titleVisibility: .visible) {
                                Button("清空对话", role: .destructive) { removeData(delete: false) }
                            }
                        Button("删除助手", role: .destructive) { confirmDelete = true }
                            .confirmationDialog("删除助手及其全部本机对话？服务商密钥会保留。", isPresented: $confirmDelete, titleVisibility: .visible) {
                                Button("删除助手和对话", role: .destructive) { removeData(delete: true) }
                            }
                    }
                }
            }
            .onAppear(perform: readKeyState)
            .safeAreaInset(edge: .bottom) {
                if let error {
                    Text(error).foregroundStyle(.red).font(.callout).padding().background(.regularMaterial)
                }
            }
            .navigationTitle(mode == .provider ? "模型设置" : mode == .create ? "创建本机助手" : "编辑本机助手")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { finish(nil) } }
                ToolbarItem(placement: .confirmationAction) { Button(mode == .create ? "创建" : "保存", action: save) }
            }
        }
    }
}

@objc(LocalAgentsPlugin)
@MainActor
final class LocalAgentsPlugin: CAPPlugin, CAPBridgedPlugin {
    nonisolated let identifier = "FlybotsLocalAgents"
    nonisolated let jsName = "FlybotsLocalAgents"
    nonisolated var pluginMethods: [CAPPluginMethod] {
        ["list", "manage", "history", "send", "cancel"].map {
            CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
        }
    }

    private var active: [UUID: (submission: UUID, task: Task<Void, Never>)] = [:]
    private var editing = false

    private func typed(_ call: CAPPluginCall, _ fields: Set<String>) throws {
        guard call.options.count == fields.count,
              call.options.keys.allSatisfy({ key in
                  guard let field = key as? String else { return false }
                  return fields.contains(field) && call.getString(field) != nil
              }) else {
            throw LocalAgentError("请求格式不正确，请更新 Flybots。")
        }
    }

    private func id(_ call: CAPPluginCall, _ field: String = "agentId") throws -> UUID {
        guard let id = UUID(uuidString: call.getString(field) ?? "") else {
            throw LocalAgentError("请重新打开助手并重试。")
        }
        return id
    }

    @objc nonisolated func list(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                try typed(call, [])
                call.resolve(["agents": try LocalLibrary.load().agents.map(\.view)])
            } catch { call.reject(localProblem(error)) }
        }
    }

    @objc nonisolated func manage(_ call: CAPPluginCall) {
        Task { @MainActor [self] in
            do {
                guard !editing, let host = bridge?.viewController, host.presentedViewController == nil,
                      let mode = LocalEditor(rawValue: call.getString("mode") ?? "") else {
                    throw LocalAgentError("暂时无法打开设置，请关闭其他窗口后重试。")
                }
                try typed(call, mode == .edit ? ["mode", "agentId"] : ["mode"])
                let library = try LocalLibrary.load()
                let original = mode == .edit ? try library.agent(id(call)) : nil
                if let original, active[original.id] != nil { throw LocalAgentError("请等助手回复或停止后再编辑。") }
                let view = LocalAgentSheet(mode: mode, original: original, library: library) { [weak self, weak host] selected in
                    guard let self, self.editing else { return }
                    self.editing = false
                    host?.dismiss(animated: true)
                    if let selected { call.resolve(["agentId": selected.uuidString]) }
                    else { call.resolve() }
                }
                let sheet = UIHostingController(rootView: view)
                sheet.isModalInPresentation = true
                editing = true
                host.present(sheet, animated: true)
                if sheet.presentingViewController == nil {
                    editing = false
                    throw LocalAgentError("无法打开设置，请返回列表重试。")
                }
            } catch { call.reject(localProblem(error)) }
        }
    }

    @objc nonisolated func history(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                try typed(call, call.options["before"] == nil ? ["agentId"] : ["agentId", "before"])
                let target = try id(call)
                let history = try LocalLibrary.load().agent(target).history
                var end = history.count
                if call.options["before"] != nil {
                    let before = try id(call, "before")
                    guard let index = history.firstIndex(where: { $0.id == before }) else {
                        throw LocalAgentError("对话已更新，请重新打开。")
                    }
                    end = index
                }
                let start = max(0, end - 16)
                call.resolve(["turns": history[start..<end].map(\.view), "hasMore": start > 0])
            } catch { call.reject(localProblem(error)) }
        }
    }

    @objc nonisolated func send(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                try typed(call, ["agentId", "submission", "text"])
                let target = try id(call), submission = try id(call, "submission")
                let agent = try LocalLibrary.load().agent(target)
                let text = (call.getString("text") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if let previous = agent.history.first(where: { $0.id == submission }) {
                    guard previous.prompt == text else { throw LocalAgentError("消息已变化，请重新发送。") }
                    call.resolve(previous.view)
                    return
                }
                guard active[target] == nil, !editing else {
                    throw LocalAgentError("助手正在回复或调整设置，请稍后重试。")
                }
                guard let key = try KeychainStore.shared.string(for: agent.provider.account) else {
                    throw LocalAgentError("请在助手设置中填写 \(agent.provider.preset.name) 的 API Key。")
                }
                active[target] = (submission, Task { @MainActor [self] in
                    defer { active[target] = nil }
                    do {
                        let reply = try await agent.respond(text: text, key: key) { [weak self] value in
                            self?.notifyListeners("partial", data: ["agentId": target.uuidString, "submission": submission.uuidString, "text": value])
                        }
                        try Task.checkCancellation()
                        let exchange = LocalExchange(id: submission, prompt: text, reply: reply)
                        var updated = try LocalLibrary.load()
                        try updated.append(exchange, to: target)
                        try updated.write()
                        call.resolve(exchange.view)
                    } catch { call.reject(localProblem(error)) }
                })
            } catch { call.reject(localProblem(error)) }
        }
    }

    @objc nonisolated func cancel(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                try typed(call, ["agentId", "submission"])
                let target = try id(call), submission = try id(call, "submission")
                if let request = active[target], request.submission == submission { request.task.cancel() }
                call.resolve()
            } catch { call.reject(localProblem(error)) }
        }
    }
}
