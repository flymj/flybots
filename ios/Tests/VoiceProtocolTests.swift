import Foundation

private func check(_ condition: @autoclosure () -> Bool, _ message: String) {
    if !condition() {
        fputs("FAIL: \(message)\n", stderr)
        exit(1)
    }
}

private func hasSend(_ effects: [VoiceMachineEffect], matching predicate: ([String: Any]) -> Bool) -> Bool {
    for effect in effects {
        if case .sendJSON(let payload) = effect, predicate(payload) { return true }
    }
    return false
}

private func hasInterrupt(_ effects: [VoiceMachineEffect]) -> Bool {
    for effect in effects {
        if case .interruptAudio = effect { return true }
    }
    return false
}

private func hasClientEvent(_ effects: [VoiceMachineEffect], type: String) -> Bool {
    for effect in effects {
        if case .emitClientEvent(let payload) = effect, (payload["type"] as? String) == type { return true }
    }
    return false
}

private func runTests() {
    // 1. URL & model validation
    if case .success(let normalized) = VoiceConfig.validateURL("https://dashscope.aliyuncs.com/", protocolKind: .qwen) {
        check(normalized == "wss://dashscope.aliyuncs.com/api-ws/v1/realtime", "normalizes https -> wss and appends default path")
    } else {
        check(false, "expected valid DashScope URL")
    }

    if case .failure = VoiceConfig.validateURL("ws://example.com/api-ws/v1/realtime", protocolKind: .qwen) {
        // ok
    } else {
        check(false, "must reject non-loopback ws://")
    }

    if case .success(let local) = VoiceConfig.validateURL("ws://127.0.0.1:8080/rt", protocolKind: .openai) {
        check(local == "ws://127.0.0.1:8080/rt", "allows loopback ws://")
    } else {
        check(false, "expected loopback ws:// allowed")
    }

    if case .failure = VoiceConfig.validateURL("wss://user:pass@dashscope.aliyuncs.com/api-ws/v1/realtime", protocolKind: .qwen) {
        // ok
    } else {
        check(false, "must reject userinfo in URL")
    }

    check(VoiceConfig.validateModel(url: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime", model: "qwen3.8-omni-flash-realtime") != nil,
          "qwen3.8-* requires workspace domain")
    check(VoiceConfig.validateModel(url: "wss://ws-123.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime", model: "qwen3.8-omni-flash-realtime") == nil,
          "qwen3.8-* accepts maas.aliyuncs.com workspace domain")

    // 2. Qwen session.update & instructions
    let instructions = VoiceProtocolCodec.instructions(agentName: "小明", recap: "用户：你好")
    check(instructions.contains("ask_agent"), "instructions mention ask_agent")
    check(instructions.contains("用户：你好"), "instructions include recap")

    let qwenUpdate = VoiceProtocolCodec.sessionUpdateJSON(config: .defaults, instructions: instructions, transcribe: true)
    let qwenSession = qwenUpdate["session"] as? [String: Any]
    check((qwenSession?["voice"] as? String) == "Tina", "default voice is Tina")
    check(((qwenSession?["input_audio_transcription"] as? [String: Any])?["model"] as? String) == "qwen3-asr-flash-realtime",
          "qwen uses qwen3-asr-flash-realtime")
    check(((qwenSession?["turn_detection"] as? [String: Any])?["type"] as? String) == "semantic_vad",
          "qwen uses semantic_vad")
    let qwenTools = qwenSession?["tools"] as? [[String: Any]]
    check(((qwenTools?.first?["function"] as? [String: Any])?["name"] as? String) == "ask_agent",
          "qwen nests ask_agent under function")

    // 3. Server event parsing
    let askJSON = Data(#"{"type":"response.function_call_arguments.done","call_id":"call_42","arguments":"{\"message\":\"查一下进度\"}"}"#.utf8)
    check(VoiceProtocolCodec.parseServerEvent(askJSON) == .ask(callId: "call_42", message: "查一下进度"),
          "parses function_call_arguments.done")

    let audioJSON = Data(#"{"type":"response.output_audio.delta","response_id":"r1","item_id":"i1","delta":"AAAA"}"#.utf8)
    check(VoiceProtocolCodec.parseServerEvent(audioJSON) == .audio(responseId: "r1", itemId: "i1", pcm: "AAAA"),
          "parses response.output_audio.delta")

    // 4. VoiceCallMachine lifecycle (qwen)
    let machine = VoiceCallMachine(callId: "c1", config: .defaults, instructions: instructions, apiKey: "sk-secret-xyz")
    let onCreated = machine.receive(.created)
    check(hasSend(onCreated) { ($0["type"] as? String) == "session.update" }, "sends session.update on created")

    // Transcription error before live retries without transcription
    let onErr = machine.receive(.error(code: "bad_param", message: "input_audio_transcription unsupported", param: "session.input_audio_transcription"))
    check(!machine.transcribe, "disables transcription on pre-live transcription error")
    check(hasSend(onErr) {
        let session = $0["session"] as? [String: Any]
        return ($0["type"] as? String) == "session.update" && session?["input_audio_transcription"] == nil
    }, "re-sends session.update without transcription")

    let onReady = machine.receive(.ready)
    check(machine.isLive && hasClientEvent(onReady, type: "live"), "transitions to live")

    // Barge-in cancels active qwen response & drops late audio
    _ = machine.receive(.responseStarted(responseId: "r1"))
    let onBarge = machine.receive(.speechStarted(itemId: "u1"))
    check(hasInterrupt(onBarge), "interrupts playback on speechStarted")
    check(hasSend(onBarge) { ($0["type"] as? String) == "response.cancel" }, "sends response.cancel for qwen")
    check(machine.receive(.audio(responseId: "r1", itemId: "i1", pcm: "AAAA")).isEmpty, "drops audio from cancelled response")
    _ = machine.receive(.speechStopped)
    _ = machine.receive(.responseDone(responseId: "r1", error: nil))

    // Tool call round-trip
    let onAsk = machine.receive(.ask(callId: "call_1", message: "查一下"))
    check(hasClientEvent(onAsk, type: "ask"), "emits ask event")
    let onAnswer = machine.answer(askId: "call_1", text: "已经完成")
    check(hasSend(onAnswer) { ($0["type"] as? String) == "conversation.item.create" }, "sends function_call_output")
    check(hasSend(onAnswer) { ($0["type"] as? String) == "response.create" }, "triggers response.create when idle")

    // API key redaction
    check(!machine.clean("bad key sk-secret-xyz here").contains("sk-secret-xyz"), "redacts API key from error text")
    check(machine.clean("bad key sk-secret-xyz here").contains("[密钥]"), "replaces API key with placeholder")

    // 5. OpenAI truncate on interrupt
    let openaiConfig = VoiceConfig(
        protocolKind: .openai,
        label: "OpenAI",
        url: VoiceProtocolKind.openai.defaultURL,
        model: VoiceProtocolKind.openai.defaultModel,
        voice: VoiceProtocolKind.openai.defaultVoice
    )
    let openaiMachine = VoiceCallMachine(callId: "c2", config: openaiConfig, instructions: instructions, apiKey: "sk-openai")
    _ = openaiMachine.receive(.ready)
    let truncate = openaiMachine.handleInterrupted(itemId: "item_9", playedMs: 420)
    check((truncate?["type"] as? String) == "conversation.item.truncate", "openai sends truncate")
    check((truncate?["audio_end_ms"] as? Int) == 420, "truncate carries playedMs")

    print("PASS: all VoiceProtocol & VoiceCallMachine tests passed")
}

@main struct VoiceProtocolTestRunner {
    static func main() {
        runTests()
    }
}
