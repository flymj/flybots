import Foundation
import XCTest
@testable import FlyVoice

private func check(_ condition: @autoclosure () -> Bool, _ message: String) {
    XCTAssertTrue(condition(), message)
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
    if case .success(let geminiURL) = VoiceConfig.validateURL("https://generativelanguage.googleapis.com/", protocolKind: .gemini) {
        check(geminiURL == "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
              "normalizes Gemini URL default path")
    } else {
        check(false, "expected valid Gemini URL")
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

    // 2. Token Plan (qwen-audio-*) vs Omni session.update
    let instructions = VoiceProtocolCodec.instructions(agentName: "小明", recap: "用户：你好")
    check(instructions.contains("每句话"), "instructions require the agent for all turns")
    check(instructions.contains("用户：你好"), "instructions include recap")

    let tpUpdate = VoiceProtocolCodec.sessionUpdateJSON(config: .defaults, instructions: instructions, transcribe: true)
    let tpSession = tpUpdate["session"] as? [String: Any]
    check((tpSession?["voice"] as? String) == "longanqian", "Token Plan default voice is longanqian")
    check((tpSession?["input_audio_format"] as? String) == "pcm", "Token Plan uses pcm input format")
    check((tpSession?["output_audio_format"] as? String) == "pcm", "Token Plan uses pcm output format")
    check(tpSession?["input_audio_transcription"] == nil, "Token Plan omits input_audio_transcription")
    check(((tpSession?["turn_detection"] as? [String: Any])?["type"] as? String) == "server_vad",
          "Token Plan uses server_vad")

    let qwenOmniConfig = VoiceConfig(
        protocolKind: .qwen,
        label: VoiceProtocolKind.qwen.displayName,
        url: VoiceProtocolKind.qwen.defaultURL,
        model: VoiceProtocolKind.qwen.defaultModel,
        voice: VoiceProtocolKind.qwen.defaultVoice
    )
    let qwenUpdate = VoiceProtocolCodec.sessionUpdateJSON(config: qwenOmniConfig, instructions: instructions, transcribe: true)
    let qwenSession = qwenUpdate["session"] as? [String: Any]
    check((qwenSession?["voice"] as? String) == "Tina", "Omni default voice is Tina")
    check(((qwenSession?["input_audio_transcription"] as? [String: Any])?["model"] as? String) == "qwen3-asr-flash-realtime",
          "qwen omni uses qwen3-asr-flash-realtime")
    check(((qwenSession?["turn_detection"] as? [String: Any])?["type"] as? String) == "semantic_vad",
          "qwen omni uses semantic_vad")
    check(qwenSession?["tools"] == nil, "ASR mode needs no model tool")
    let qwenTools = tpSession?["tools"] as? [[String: Any]]
    check(((qwenTools?.first?["function"] as? [String: Any])?["name"] as? String) == "ask_agent",
          "qwen nests ask_agent under function")

    // 3. Server event parsing (Qwen/OpenAI + Gemini)
    let askJSON = Data(#"{"type":"response.function_call_arguments.done","call_id":"call_42","arguments":"{\"message\":\"查一下进度\"}"}"#.utf8)
    check(VoiceProtocolCodec.parseServerEvent(askJSON) == .ask(callId: "call_42", message: "查一下进度"),
          "parses function_call_arguments.done")

    let audioJSON = Data(#"{"type":"response.output_audio.delta","response_id":"r1","item_id":"i1","delta":"AAAA"}"#.utf8)
    check(VoiceProtocolCodec.parseServerEvent(audioJSON) == .audio(responseId: "r1", itemId: "i1", pcm: "AAAA"),
          "parses response.output_audio.delta")

    let geminiReady = Data(#"{"setupComplete":{}}"#.utf8)
    check(VoiceProtocolCodec.parseServerEvents(geminiReady, wireProtocol: .gemini) == [.ready], "parses Gemini setupComplete")

    let geminiContent = Data(#"{"serverContent":{"interrupted":true,"inputTranscription":{"text":"你好"},"outputTranscription":{"text":"在呢"},"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"BBBB"}}]},"turnComplete":true},"toolCall":{"functionCalls":[{"id":"g1","name":"ask_agent","args":{"message":"查状态"}}]}}"#.utf8)
    let parsedGemini = VoiceProtocolCodec.parseServerEvents(geminiContent, wireProtocol: .gemini)
    check(parsedGemini.contains(.geminiInterrupted), "parses Gemini interrupted")
    check(parsedGemini.contains(.geminiHeardDelta(text: "你好")), "parses Gemini inputTranscription")
    check(parsedGemini.contains(.spoken(responseId: "", itemId: "", delta: "在呢")), "parses Gemini outputTranscription")
    check(parsedGemini.contains(.audio(responseId: "", itemId: "", pcm: "BBBB")), "parses Gemini inlineData audio")
    check(parsedGemini.contains(.geminiTurnComplete), "parses Gemini turnComplete")
    check(parsedGemini.contains(.ask(callId: "g1", message: "查状态")), "parses Gemini toolCall")

    // 4. Model discovery parsers
    let qwenModels = Data(#"{"data":[{"id":"qwen-max"},{"id":"qwen-audio-3.0-realtime-plus"}]}"#.utf8)
    check(VoiceProtocolCodec.parseRealtimeModels(wireProtocol: .qwen, data: qwenModels) == ["qwen-audio-3.0-realtime-plus"],
          "filters qwen realtime models")
    let openaiModels = Data(#"{"data":[{"id":"gpt-5"},{"id":"gpt-realtime-2.1"}]}"#.utf8)
    check(VoiceProtocolCodec.parseRealtimeModels(wireProtocol: .openai, data: openaiModels) == ["gpt-realtime-2.1"],
          "filters openai realtime models")
    let geminiModels = Data(#"{"models":[{"name":"models/gemini-2.5-pro","supportedGenerationMethods":["generateContent"]},{"name":"models/gemini-live-1","supportedGenerationMethods":["bidiGenerateContent"]}]}"#.utf8)
    check(VoiceProtocolCodec.parseRealtimeModels(wireProtocol: .gemini, data: geminiModels) == ["gemini-live-1"],
          "filters gemini bidiGenerateContent models")

    // 5. VoiceCallMachine lifecycle (qwen omni)
    let machine = VoiceCallMachine(callId: "c1", config: qwenOmniConfig, instructions: instructions, apiKey: "sk-secret-xyz")
    let onCreated = machine.receive(.created)
    check(hasSend(onCreated) { ($0["type"] as? String) == "session.update" }, "sends session.update on created")

    let direct = VoiceCallMachine(callId: "direct", config: qwenOmniConfig, instructions: instructions, apiKey: "")
    _ = direct.receive(.ready)
    _ = direct.receive(.speechStarted(itemId: "u1"))
    _ = direct.receive(.speechStopped)
    let heard = direct.receive(.heard(itemId: "u1", text: "早上好"))
    check(hasClientEvent(heard, type: "ask"), "a final greeting reaches the current agent without a tool call")
    check(direct.receive(.heard(itemId: "u1", text: "早上好")).isEmpty, "a replayed final sends nothing")
    check(direct.receive(.ask(callId: "extra", message: "打招呼")).isEmpty, "a model tool call cannot duplicate a final")
    check(direct.receive(.audio(responseId: "auto", itemId: "i", pcm: "AAAA")).isEmpty, "no autonomous answer")
    let directReply = direct.answer(askId: direct.pendingAsks.first ?? "", text: "早上好，张先生。")
    check(hasSend(directReply) { ($0["type"] as? String) == "response.create" }, "agent reply initiates voice playback")
    _ = direct.receive(.responseStarted(responseId: "answer"))
    check(!direct.receive(.audio(responseId: "answer", itemId: "i", pcm: "AAAA")).isEmpty, "agent reply plays")
    check(!hasClientEvent(direct.receive(.heard(itemId: "u2", text: "")), type: "ask"), "empty transcripts are never sent")

    let onErr = machine.receive(.error(code: "bad_param", message: "input_audio_transcription unsupported", param: "session.input_audio_transcription"))
    check(!machine.transcribe, "disables transcription on pre-live transcription error")
    check(hasSend(onErr) {
        let session = $0["session"] as? [String: Any]
        return ($0["type"] as? String) == "session.update" && session?["input_audio_transcription"] == nil
    }, "re-sends session.update without transcription")

    let onReady = machine.receive(.ready)
    check(machine.isLive && hasClientEvent(onReady, type: "live"), "transitions to live")

    _ = machine.receive(.responseStarted(responseId: "r1"))
    let onBarge = machine.receive(.speechStarted(itemId: "u1"))
    check(hasInterrupt(onBarge), "interrupts playback on speechStarted")
    check(hasSend(onBarge) { ($0["type"] as? String) == "response.cancel" }, "sends response.cancel for qwen")
    check(machine.receive(.audio(responseId: "r1", itemId: "i1", pcm: "AAAA")).isEmpty, "drops audio from cancelled response")
    _ = machine.receive(.speechStopped)
    _ = machine.receive(.responseDone(responseId: "r1", error: nil))

    let onAsk = machine.receive(.ask(callId: "call_1", message: "查一下"))
    check(hasClientEvent(onAsk, type: "ask"), "emits ask event")
    let onAnswer = machine.answer(askId: "call_1", text: "已经完成")
    check(hasSend(onAnswer) { ($0["type"] as? String) == "conversation.item.create" }, "sends function_call_output")
    check(hasSend(onAnswer) { ($0["type"] as? String) == "response.create" }, "triggers response.create when idle")

    check(!machine.clean("bad key sk-secret-xyz here").contains("sk-secret-xyz"), "redacts API key from error text")
    check(machine.clean("bad key sk-secret-xyz here").contains("[密钥]"), "replaces API key with placeholder")

    // 6. Gemini VoiceCallMachine lifecycle
    let geminiConfig = VoiceConfig(
        protocolKind: .gemini,
        label: "Google Gemini",
        url: VoiceProtocolKind.gemini.defaultURL,
        model: VoiceProtocolKind.gemini.defaultModel,
        voice: VoiceProtocolKind.gemini.defaultVoice
    )
    let geminiMachine = VoiceCallMachine(callId: "cg", config: geminiConfig, instructions: instructions, apiKey: "AIza+secret/key")
    check(hasSend(geminiMachine.onSocketOpen()) { $0["setup"] != nil }, "gemini sends setup on socket open")
    check(hasClientEvent(geminiMachine.receive(.ready), type: "live"), "gemini transitions to live on ready")
    check(geminiMachine.appendAudio("AAAA")?["realtimeInput"] != nil, "gemini sends realtimeInput audio")
    _ = geminiMachine.receive(.geminiHeardDelta(text: "查"))
    _ = geminiMachine.receive(.geminiHeardDelta(text: "天气"))
    check(geminiMachine.pendingAsks.isEmpty, "partial Gemini transcription waits for a turn boundary")
    check(hasClientEvent(geminiMachine.receive(.geminiTurnComplete), type: "ask"), "Gemini final reaches agent")
    let geminiAnswer = geminiMachine.answer(askId: "voice-1", text: "晴")
    check(hasSend(geminiAnswer) { ($0["realtimeInput"] as? [String: String])?["text"]?.contains("晴") == true }, "Gemini reads agent reply")
    check(!hasSend(geminiAnswer) { ($0["type"] as? String) == "response.create" }, "gemini does not send response.create")
    check(!geminiMachine.clean("err AIza%2Bsecret%2Fkey").contains("AIza%2Bsecret%2Fkey"), "redacts percent-encoded key")

    // 7. OpenAI truncate on interrupt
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

}

final class VoiceProtocolTests: XCTestCase {
    func testRealtimeConversations() {
        runTests()
    }

    func testStorageIsBoundToEndpointAndProvider() throws {
        let first = VoiceConfigStore.keyAccount(for: .openai, url: "wss://server.test/v1/realtime")
        XCTAssertNotEqual(first, VoiceConfigStore.keyAccount(for: .openai, url: "wss://server.test/v2/realtime"))
        XCTAssertNotEqual(first, VoiceConfigStore.keyAccount(for: .gemini, url: "wss://server.test/v1/realtime"))
    }
}
