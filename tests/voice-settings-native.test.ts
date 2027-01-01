import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"

const source = (name: string) => readFileSync(new URL("../vendor/flyvoice/Sources/FlyVoice/" + name, import.meta.url), "utf8")
const settings = source("VoiceSettingsView.swift")
const plugin = source("VoiceCall.swift")

test("model discovery and WebSocket handshakes both refuse redirects", () => {
  expect(settings).toContain("willPerformHTTPRedirection")
  expect(settings).toContain("completionHandler(nil)")
  expect(settings).toContain("VoiceNetworkDelegate.models.data(for: request)")
  expect(settings).toContain("delegate: VoiceNetworkDelegate()")
  expect(plugin).toContain("let delegate = VoiceNetworkDelegate()")
  expect(plugin).toContain("configuration: .ephemeral, delegate: delegate")
})

test("changing a destination clears draft secrets and model refresh uses the validated destination", () => {
  expect(settings).toContain("set: { changeEndpoint($0) }")
  const update = settings.slice(settings.indexOf("func changeEndpoint("), settings.indexOf("private var availableModels"))
  expect(update).toContain('apiKey = ""')
  expect(settings).toContain("loadAPIKey(for: protocolKind, url: validatedURL)")
  expect(settings).toContain("saveAPIKey(trimmedKey, for: protocolKind, url: validatedURL)")
  expect(plugin).toContain("loadAPIKey(for: config.protocolKind, url: config.url)")
})

test("a late permission response cannot take over a newer voice call or its transport", () => {
  const start = plugin.slice(plugin.indexOf("await AVAudioApplication.requestRecordPermission()"), plugin.indexOf("try self.audioEngine.start("))
  expect(start).toContain("self.activeCall == nil")
  expect(start).toContain("self.pendingStart == token")
  expect(start).toContain("VoiceConfigStore.loadConfig() == config")
  const send = plugin.slice(plugin.indexOf("private func sendJSON("), plugin.indexOf("private func endCall("))
  expect(send).toContain("endCall(expectedCallId: callId")
  expect(send).toContain("guard error != nil")
})

const hasSwift = process.platform === "darwin" && spawnSync("swift", ["--version"]).status === 0
test.if(hasSwift)("voice keys stay scoped to the selected provider and endpoint using an in-memory Keychain", () => {
  const store = settings.slice(settings.indexOf("final class VoiceNetworkDelegate"), settings.indexOf("#if os(iOS)\nprivate let customOptionValue"))
  const harness = [
    source("VoiceProtocol.swift"),
    "import CryptoKit",
    "final class KeychainStore {",
    "  static let shared = KeychainStore()",
    "  var values: [String:String] = [:]",
    "  func set(_ value: String, for account: String) throws { values[account] = value }",
    "  func string(for account: String) throws -> String? { values[account] }",
    "  func remove(_ account: String) throws { values.removeValue(forKey: account) }",
    "}",
    store,
    'let one = "wss://voice.example.org/v1/realtime", two = "wss://other.example.org/v1/realtime"',
    'try KeychainStore.shared.set("unbound", for: "voice-realtime-api-key-openai")',
    'precondition(VoiceConfigStore.loadAPIKey(for: .openai, url: one) == nil)',
    'try VoiceConfigStore.saveAPIKey("first", for: .openai, url: one)',
    'precondition(VoiceConfigStore.loadAPIKey(for: .openai, url: two) == nil)',
    'precondition(VoiceConfigStore.loadAPIKey(for: .openai, url: one + "/x") == nil)',
    'precondition(VoiceConfigStore.loadAPIKey(for: .gemini, url: one) == nil)',
    'try VoiceConfigStore.saveAPIKey("second", for: .openai, url: two)',
    'precondition(VoiceConfigStore.loadAPIKey(for: .openai, url: one) == "first")',
    'try VoiceConfigStore.removeAPIKey(for: .openai, url: one)',
    'precondition(VoiceConfigStore.loadAPIKey(for: .openai, url: one) == nil)',
    'precondition(VoiceConfigStore.loadAPIKey(for: .openai, url: two) == "second")',
    'let session = VoiceNetworkDelegate.models',
    'let target = URL(string: "https://other.example.org/models")!',
    'let redirect = HTTPURLResponse(url: URL(string: "https://voice.example.org/models")!, statusCode: 307, httpVersion: nil, headerFields: ["Location": target.absoluteString])!',
    'let delegate = session.delegate as! VoiceNetworkDelegate',
    'var refused = false',
    'delegate.urlSession(session, task: session.dataTask(with: redirect.url!), willPerformHTTPRedirection: redirect, newRequest: URLRequest(url: target)) { refused = $0 == nil }',
    'precondition(refused)',
    'session.invalidateAndCancel()',
  ].join("\n")
  const run = spawnSync("swift", ["-"], { input: harness, encoding: "utf8", timeout: 45_000 })
  expect(run.status, run.stderr).toBe(0)
}, 50_000)
