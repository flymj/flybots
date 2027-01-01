// The phone owns the agent and its history. Only an explicit send contacts
// the chosen provider. No tool calls, credentials or network targets in JS.
import Foundation

struct LocalAgentError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

enum LocalProvider: String, CaseIterable, Codable {
    case bailian, openAI, google, kimiCode, openCodeGo

    var preset: (name: String, base: String, model: String) {
        switch self {
        case .bailian: return ("百炼 Token Plan", "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", "qwen3.8-max")
        case .openAI: return ("OpenAI", "https://api.openai.com/v1", "gpt-5-mini")
        case .google: return ("Google Gemini", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-helium")
        case .kimiCode: return ("Kimi Code", "https://api.kimi.com/coding/v1", "k3.2-flash")
        case .openCodeGo: return ("OpenCode Go", "https://opencode.ai/inference/go/openai/v1", "kimi-k3")
        }
    }

    // Include the origin so changing a preset cannot transfer an old key.
    var account: String { "local-llm:\(rawValue):\(preset.base)" }

    func validate(key: String) throws {
        guard (1...1024).contains(key.utf8.count), key.utf8.allSatisfy({ (33...126).contains($0) }),
              self != .bailian || key.hasPrefix("sk-sp-") else {
            throw LocalAgentError(self == .bailian ? "请输入以 sk-sp- 开头的百炼 Token Plan 专属密钥。" : "请重新复制 API Key，检查是否含有空格或换行。")
        }
    }

    func check(status: Int) throws {
        let reason: String
        switch status {
        case 200...299: return
        case 300...399: reason = "已拒绝重定向，请检查网络或更新应用。"
        case 401: reason = "请在模型设置中更新 API Key。"
        case 403: reason = "请检查套餐是否允许此模型及第三方客户端。"
        case 400, 404, 422: reason = "请检查模型 ID 及其对聊天接口的支持。"
        case 429: reason = "请检查额度或稍后重试。"
        default: reason = "请检查服务状态，稍后重试。"
        }
        throw LocalAgentError("\(preset.name) 返回 HTTP \(status)。\(reason)")
    }
}

struct LocalExchange: Codable {
    let id: UUID
    let prompt: String
    let reply: String

    var view: [String: String] { ["id": id.uuidString, "prompt": prompt, "reply": reply] }
}

struct LocalAgent: Codable {
    let id: UUID
    var name: String
    let provider: LocalProvider
    var model: String
    var instructions: String
    var history: [LocalExchange] = []

    var view: [String: String] {
        ["id": id.uuidString, "name": name, "provider": provider.preset.name, "model": model]
    }

    static func checkModel(_ model: String) throws {
        guard model.utf8.count <= 120,
              model.range(of: #"^[A-Za-z0-9][A-Za-z0-9._:/-]*\z"#, options: .regularExpression) != nil else {
            throw LocalAgentError("请填写服务商支持的模型 ID，最长 120 个字符。")
        }
    }

    func validate() throws {
        try Self.checkModel(model)
        guard !name.isEmpty, name.count <= 64, instructions.count <= 8_000 else {
            throw LocalAgentError("请填写 1–64 个字的名称，角色说明最多 8,000 字。")
        }
    }

    func request(text: String, key: String) throws -> URLRequest {
        try validate()
        try provider.validate(key: key)
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.utf8.count <= 64_000 else {
            throw LocalAgentError("请输入消息，单条消息最多 64 KB。")
        }
        var messages: [[String: String]] = []
        if !instructions.isEmpty { messages.append(["role": "system", "content": instructions]) }
        var budget = 96_000
        var recent: [LocalExchange] = []
        for exchange in history.suffix(16).reversed() {
            budget -= exchange.prompt.utf8.count + exchange.reply.utf8.count
            if budget < 0 { break }
            recent.append(exchange)
        }
        for exchange in recent.reversed() {
            messages.append(["role": "user", "content": exchange.prompt])
            messages.append(["role": "assistant", "content": exchange.reply])
        }
        messages.append(["role": "user", "content": text])
        var request = URLRequest(url: URL(string: provider.preset.base + "/chat/completions")!)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["model": model, "stream": true, "messages": messages])
        return request
    }
}

// A failed read (including locked data protection) is never treated as an
// empty library. Read the latest copy after awaits so concurrent agents merge.
struct LocalLibrary: Codable {
    var models: [String: String] = [:]
    var agents: [LocalAgent] = []

    static var file: URL {
        URL.applicationSupportDirectory.appending(path: "Flybots/local-agents-v1.json")
    }

    static func load(from file: URL = file) throws -> Self {
        do {
            return try JSONDecoder().decode(Self.self, from: Data(contentsOf: file))
        } catch CocoaError.fileReadNoSuchFile {
            return Self()
        } catch {
            throw LocalAgentError("无法读取本机助手。请解锁设备并重试，原有记录已保留。")
        }
    }

    func agent(_ id: UUID) throws -> LocalAgent {
        guard let agent = agents.first(where: { $0.id == id }) else {
            throw LocalAgentError("未找到助手，请返回列表刷新。")
        }
        return agent
    }

    mutating func save(_ agent: LocalAgent) throws {
        try agent.validate()
        if let index = agents.firstIndex(where: { $0.id == agent.id }) {
            guard agents[index].provider == agent.provider else {
                throw LocalAgentError("如需更换服务商，请新建助手。")
            }
            let history = agents[index].history
            agents[index] = agent
            agents[index].history = history
        } else {
            agents.insert(agent, at: 0)
        }
    }

    mutating func append(_ exchange: LocalExchange, to id: UUID) throws {
        guard let index = agents.firstIndex(where: { $0.id == id }) else {
            throw LocalAgentError("助手已移除，无法保存回复。")
        }
        agents[index].history.append(exchange)
        let current = agents.remove(at: index)
        agents.insert(current, at: 0)
    }

    func write(to file: URL = Self.file) throws {
        let data = try JSONEncoder().encode(self)
        guard data.count <= 8 * 1024 * 1024 else {
            throw LocalAgentError("本机助手记录已达 8 MB，请清理不再需要的对话后重试。")
        }
        do {
            let folder = file.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: file, options: [.atomic, .completeFileProtection])
        } catch {
            throw LocalAgentError("未能保存到本机，请解锁设备并检查存储空间。")
        }
    }
}

// Accept only the assistant's visible text. Ignore reasoning, tool calls and
// raw provider errors, and never commit a prematurely disconnected stream.
struct LocalChatStream {
    private(set) var text = ""
    private(set) var finished = false
    private(set) var done = false
    private var consumed = 0

    mutating func consume(_ line: String) throws {
        consumed += line.utf8.count
        guard consumed <= 4 * 1024 * 1024 else { throw LocalAgentError("回复过大，请缩短问题后重试。") }
        if line.isEmpty || line.hasPrefix(":") || line.hasPrefix("event:") { return }
        let streamed = line.hasPrefix("data:")
        let payload = streamed ? String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces) : line
        if payload == "[DONE]" { done = true; return }
        guard let value = try? JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any],
              let choices = value["choices"] as? [[String: Any]], value["error"] == nil else {
            throw LocalAgentError("模型返回异常，请核对服务商、模型及套餐。")
        }
        guard let choice = choices.first else { return }
        if let reason = choice["finish_reason"] as? String {
            guard reason == "stop" else { throw LocalAgentError("模型未返回完整文本，请缩短或调整问题后重试。") }
            finished = true
        }
        let part = (choice["delta"] ?? choice["message"]) as? [String: Any]
        text += part?["content"] as? String ?? ""
        guard text.utf8.count <= 256_000 else { throw LocalAgentError("回复超过 256 KB，请让助手分段回答。") }
        if !streamed { done = true }
    }

    func answer() throws -> String {
        guard finished || done, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw LocalAgentError("没有收到完整的模型回复，请检查网络和模型设置后重试。")
        }
        return text
    }
}

private final class LocalChatDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

extension LocalAgent {
    func respond(text: String, key: String, partial: @escaping @MainActor (String) -> Void) async throws -> String {
        let request = try request(text: text, key: key)
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 45
        config.timeoutIntervalForResource = 150
        config.httpShouldSetCookies = false
        config.urlCache = nil
        let session = URLSession(configuration: config, delegate: LocalChatDelegate(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (bytes, response) = try await session.bytes(for: request)
        try provider.check(status: (response as? HTTPURLResponse)?.statusCode ?? 0)
        var stream = LocalChatStream()
        var lastUpdate = Date.distantPast
        for try await line in bytes.lines {
            try Task.checkCancellation()
            try stream.consume(line)
            if stream.done { break }
            if !stream.text.isEmpty, Date().timeIntervalSince(lastUpdate) >= 0.1 {
                await partial(stream.text.replacingOccurrences(of: key, with: "[密钥]"))
                lastUpdate = Date()
            }
        }
        return try stream.answer().replacingOccurrences(of: key, with: "[密钥]")
    }
}
