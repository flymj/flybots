import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { createMobileA2aBackend, createA2aFetch, encodeBase64, type A2aTransportPlugin } from "../src/mobile/a2a-transport.ts"

const bot = { id: "a2a-1", kind: "a2a", name: "Peer", host: "Bot 1", agentUrl: "https://a2a-1.invalid/a2a/agents/x", description: "", streaming: false, state: "ready" } as const
const url = "https://a2a-1.invalid/a2a/artifacts/abc_123-4"
const plugin: A2aTransportPlugin = {
  async a2aStream() { throw Error("unexpected stream") }, async a2aCancelStream() {},
  async addListener() { throw Error("unexpected listener") }, async a2aRequest() { throw Error("unexpected request") },
}

test("only bare same-origin artifact GETs cross the bridge", async () => {
  const calls: unknown[] = []
  const fetch = createA2aFetch({ ...plugin, async a2aRequest(input) {
    calls.push(input)
    return { status: 200, headers: {}, bodyBase64: "AP8=" }
  } }, bot)
  for (const bad of [url + "?x", url + "#", url + "%2Fabc", url + "/x", url.replace("a2a-1", "foreign"), url.replace("//", "//user@")]) {
    await expect(fetch(bad)).rejects.toThrow()
  }
  await expect(fetch(url, { method: "POST" })).rejects.toThrow()
  await expect(fetch(url, { body: "data" })).rejects.toThrow()
  const bytes = await (await fetch(url, { headers: { Authorization: "unused" } })).arrayBuffer()
  expect([...new Uint8Array(bytes)]).toEqual([0, 255])
  expect(calls).toEqual([{ botId: bot.id, method: "GET", path: "/a2a/artifacts/abc_123-4" }])
})

test("SDK sends selected file bytes, releases handles after success, and reopens received bytes from native cache", async () => {
  const cache = new Map<string, string>()
  const reads: unknown[] = []
  const contents = new Uint8Array(50001).fill(255)
  const native: A2aTransportPlugin = {
    ...plugin,
    async a2aReadFiles(input) {
      reads.push(input)
      return { files: [{ name: "send.txt", mediaType: "text/plain", contentBase64: "YWJj" }] }
    },
    async a2aArtifact({ botId, runId, revisionId, contentBase64 }) {
      const key = JSON.stringify([botId, runId, revisionId])
      if (contentBase64 !== undefined) cache.set(key, contentBase64)
      return cache.has(key) ? { contentBase64: cache.get(key)! } : {}
    },
    async a2aRequest(input) {
      const headers = { "content-type": "application/json" }
      if (input.path.startsWith("/a2a/artifacts/")) return { status: 200, headers, bodyBase64: encodeBase64(contents) }
      if (!input.body) return { status: 200, headers, bodyBase64: btoa(JSON.stringify({ name: "Peer", capabilities: {} })) }
      const rpc = JSON.parse(input.body)
      expect(rpc.params.message.parts).toContainEqual({ raw: "YWJj", filename: "send.txt", mediaType: "text/plain" })
      const task = { id: "run1", status: { state: "TASK_STATE_COMPLETED" }, artifacts: [{ artifactId: "reply", parts: [{ url, filename: "reply.bin" }] }] }
      return { status: 200, headers, bodyBase64: btoa(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { task } })) }
    },
  }
  const run = await createMobileA2aBackend(native, bot).startRun({ agent: { ownerAccountId: "peer.example", agentId: "a2a" }, input: "hi", fileRefs: [{ uploadId: "h" }] })
  expect(reads).toEqual([{ botId: bot.id, handles: ["h"] }, { botId: bot.id, handles: ["h"], release: true }])
  const restored = createMobileA2aBackend({ ...native, a2aRequest: plugin.a2aRequest }, bot)
  const received = run.artifacts!.find(file => file.name === "reply.bin")!
  expect((await restored.getRunArtifactContent!(run.taskId, received.revisionId)).bytes).toEqual(contents)
  const sent = run.artifacts!.find(file => file.name === "send.txt")!
  expect((await restored.getRunArtifactContent!(run.taskId, sent.revisionId)).bytes).toEqual(new TextEncoder().encode("abc"))
})

test.skipIf(process.platform !== "darwin")("Swift stages binary files off-main and scopes reusable handles until release", () => {
  const source = readFileSync(new URL("../ios/App/App/A2aFiles.swift", import.meta.url), "utf8")
  const reader = readFileSync(new URL("../ios/App/App/QcaAttachment.swift", import.meta.url), "utf8")
  const result = spawnSync("swift", ["-"], { encoding: "utf8", input: `
import Foundation
import UniformTypeIdentifiers
struct QcaFailure: Error { let code: String, message: String, status: Int }
enum A2aTaskDelegate { static let maxResponseBytes = 8388608 }
@MainActor enum QcaAttachment {
${reader.slice(reader.indexOf("nonisolated static func failure("), reader.indexOf("nonisolated static func sniffImage"))}
}
@MainActor final class A2aFiles {
${source.slice(source.indexOf("struct Upload:"), source.indexOf("func remove(_ bot: String) async"))}
${source.slice(source.indexOf("nonisolated static func prepare"), source.indexOf("func show("))}
}
let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".bin")
defer { try? FileManager.default.removeItem(at: file) }
try Data([0, 255]).write(to: file)
let files = A2aFiles()
let picked = try await Task.detached { try A2aFiles.prepare("one", [file]) }.value
let metadata = files.stage(picked)[0]
precondition(metadata["contentBase64"] == nil && metadata["sizeBytes"] as? Int == 2)
let handle = metadata["handle"] as! String
precondition((try? files.read("two", [handle], release: false)) == nil)
precondition((try? files.read("one", [handle, handle], release: false)) == nil)
_ = try files.read("two", [handle], release: true)
for _ in 0..<2 {
    let read = try files.read("one", [handle], release: false)
    precondition(read[0]["contentBase64"] as? String == "AP8=")
}
_ = try files.read("one", [handle], release: true)
precondition((try? files.read("one", [handle], release: false)) == nil)
precondition((try? A2aFiles.prepare("one", Array(repeating: file, count: 9))) == nil)
try Data(repeating: 1, count: 4194305).write(to: file)
precondition((try? A2aFiles.prepare("one", [file, file])) == nil)
try Data().write(to: file)
precondition((try? A2aFiles.prepare("one", [file])) == nil)
` })
  expect(result.stderr).toBe("")
  expect(result.status).toBe(0)
}, 30000)

test.skipIf(process.platform !== "darwin")("Swift disk cache survives a new instance and separates bots and runs", () => {
  const source = readFileSync(new URL("../ios/App/App/A2aFiles.swift", import.meta.url), "utf8")
  const result = spawnSync("swift", ["-"], { encoding: "utf8", input: `
import Foundation
import CryptoKit
struct QcaFailure: Error { let code: String, message: String, status: Int }
enum A2aTaskDelegate { static let maxResponseBytes = 8388608 }
enum A2aPin { static func sha256Hex(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() } }
${source.slice(source.indexOf("private func attachmentData"), source.indexOf("@MainActor"))}
let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
defer { try? FileManager.default.removeItem(at: root) }
_ = try await A2aArtifactCache(root: root).access(bot: "one", run: "../run", revision: "rev", content: "AP8=")
let restored = A2aArtifactCache(root: root)
func read(_ bot: String, _ run: String) async throws -> String? {
    try await restored.access(bot: bot, run: run, revision: "rev", content: nil)["contentBase64"] as? String
}
let first = try await read("one", "../run")
let second = try await read("two", "../run")
let third = try await read("one", "run")
await restored.remove("one")
let removed = try await read("one", "../run")
precondition(first == "AP8=" && second == nil && third == nil && removed == nil)
` })
  expect(result.stderr).toBe("")
  expect(result.status).toBe(0)
}, 30000)

test.skipIf(process.platform !== "darwin")("Swift maps only pinned origins in JSON and split SSE chunks", () => {
  const source = readFileSync(new URL("../ios/App/App/A2aTransport.swift", import.meta.url), "utf8")
  const result = spawnSync("swift", ["-"], { encoding: "utf8", input: `
import Foundation
enum QcaIds { static func matches(_ text: String, _ pattern: String) -> Bool { text.range(of: pattern, options: .regularExpression) != nil } }
${source.slice(source.indexOf("final class A2aArtifactMapper"), source.indexOf("// MARK: - per-task delegate"))}
let mapper = A2aArtifactMapper(bot: "a2a-1", stored: "https://peer.test/a2a/agents/x", routed: URL(string: "https://10.0.0.1/a2a/agents/x"))
for host in ["peer.test", "10.0.0.1", "foreign.test", "peer.test:444", "a2a-1.invalid"] {
    let bytes = try! JSONSerialization.data(withJSONObject: ["url": "https://" + host + "/a2a/artifacts/abc_123-4"])
    let response = try! JSONSerialization.jsonObject(with: mapper.json(bytes)) as! [String:String]
    precondition(response["url"] == (["peer.test", "10.0.0.1"].contains(host) ? "${url}" : ""))
    let frame = Data("data: ".utf8) + bytes + Data([10,10])
    var out = Data()
    for byte in frame { out.append(mapper.lines(Data([byte]))) }
    precondition(!out.isEmpty && !String(decoding: out, as: UTF8.self).contains("peer.test"))
}
` })
  expect(result.stderr).toBe("")
  expect(result.status).toBe(0)
}, 30000)
