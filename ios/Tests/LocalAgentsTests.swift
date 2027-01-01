import Foundation

@main
enum LocalAgentsTests {
    static func main() throws {
        let urls: [LocalProvider: String] = [
            .bailian: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions",
            .openAI: "https://api.openai.com/v1/chat/completions",
            .google: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
            .kimiCode: "https://api.kimi.com/coding/v1/chat/completions",
            .openCodeGo: "https://opencode.ai/inference/go/openai/v1/chat/completions",
        ]
        precondition(Set(LocalProvider.allCases.map(\.account)).count == urls.count)
        let testKey = "sk-sp-unavailable-for-real-requests"
        let file = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        var library = try LocalLibrary.load(from: file)
        precondition(library.agents.isEmpty)
        for provider in LocalProvider.allCases {
            var agent = LocalAgent(id: UUID(), name: "Translator", provider: provider, model: provider.preset.model, instructions: "Translate")
            for i in 0..<17 { agent.history.append(LocalExchange(id: UUID(), prompt: "prompt \(i)", reply: "reply \(i)")) }
            let request = try agent.request(text: "中文", key: testKey)
            precondition(request.url?.absoluteString == urls[provider])
            precondition(request.httpMethod == "POST")
            precondition(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(testKey)")
            let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
            let messages = body["messages"] as! [[String: String]]
            precondition(body["stream"] as? Bool == true && body["model"] as? String == provider.preset.model)
            precondition(messages.count == 34 && messages.first?["role"] == "system" && messages[1]["content"] == "prompt 1")
            precondition(messages.last?["content"] == "中文")
            precondition(!String(decoding: request.httpBody!, as: UTF8.self).contains(testKey))
            precondition((try? agent.request(text: "", key: testKey)) == nil)
            precondition((try? agent.request(text: "hello", key: "test\r\nInjected")) == nil)
            precondition((try? provider.check(status: 307)) == nil)
            precondition((try? provider.check(status: 403)) == nil)
            precondition(Set(agent.view.keys) == ["id", "name", "model", "provider"])
            try library.save(agent)
        }
        precondition((try? LocalProvider.bailian.validate(key: "sk-pay-as-you-go")) == nil)
        precondition((try? LocalAgent.checkModel("model\nx")) == nil)
        let first = library.agents[0]
        let changed = LocalAgent(id: first.id, name: "Other", provider: .google, model: "custom", instructions: "")
        precondition((try? library.save(changed)) == nil)
        let exchange = LocalExchange(id: UUID(), prompt: "继续", reply: "收到")
        try library.append(exchange, to: first.id)
        try library.save(first)
        try library.write(to: file)
        let reloaded = try LocalLibrary.load(from: file)
        let restored = try reloaded.agent(first.id)
        precondition(restored.history.last?.id == exchange.id && reloaded.agents.count == 5)
        try Data("corrupted".utf8).write(to: file)
        precondition((try? LocalLibrary.load(from: file)) == nil)

        var stream = LocalChatStream()
        try stream.consume(": heartbeat")
        try stream.consume(#"data: {"choices":[{"delta":{"reasoning_content":"private"}}]}"#)
        try stream.consume(#"data: {"choices":[{"delta":{"content":"你"}}]}"#)
        precondition(stream.text == "你" && (try? stream.answer()) == nil)
        try stream.consume(#"data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}"#)
        try stream.consume("data: [DONE]")
        precondition((try? stream.answer()) == "你好")
        var broken = LocalChatStream()
        precondition((try? broken.consume(#"data: {"error":{"message":"sensitive"}}"#)) == nil)
        precondition((try? broken.consume(#"data: {"choices":[{"finish_reason":"length"}]}"#)) == nil)
        precondition((try? broken.answer()) == nil)
        print("OK")
    }
}
