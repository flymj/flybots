// Task 2: the native A2A transport and import must keep the credential
// boundary. Static assertions pin the Swift safety rules; where a Swift
// toolchain exists, the behavioral test compiles the real sources and runs
// the pure logic (connection parsing, botId derivation, path validation,
// certificate-pin matching, bot-view shape) in the Swift interpreter.
import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { createHash, X509Certificate } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:tls"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const appRoot = new URL("../ios/App/App/", import.meta.url)
const read = (file: string): string => readFileSync(new URL(file, appRoot), "utf8")
const methods = ["pmLinks", "pmChat", "a2aBots", "a2aScan", "a2aPaste", "a2aFinishImport", "a2aRemove", "a2aRequest", "a2aStream", "a2aCancelStream"] as const

describe("the A2A bridge methods are registered", () => {
  test("Swift and the linked Objective-C category export the same promises", () => {
    const swift = [...read("FlybotsQcaPlugin.swift").matchAll(/CAPPluginMethod\(name: "(\w+)", returnType: CAPPluginReturnPromise\)/g)].map(m => m[1])
    const objc = [...read("FlybotsQcaPlugin.m").matchAll(/CAP_PLUGIN_METHOD\((\w+), CAPPluginReturnPromise\)/g)].map(m => m[1])
    expect(objc.sort()).toEqual(swift.sort())
    expect(new Set(objc).size).toBe(objc.length)
  })

  test("the Swift plugin lists and implements every method", () => {
    const plugin = read("FlybotsQcaPlugin.swift")
    for (const method of methods) {
      expect(plugin).toContain(`CAPPluginMethod(name: "${method}", returnType: CAPPluginReturnPromise)`)
      expect(plugin).toContain(`@objc func ${method}(_ call: CAPPluginCall)`)
    }
  })

  test("the CAP_PLUGIN macro lists every method", () => {
    const macro = read("FlybotsQcaPlugin.m")
    for (const method of methods) {
      expect(macro).toContain(`CAP_PLUGIN_METHOD(${method}, CAPPluginReturnPromise)`)
    }
  })

  test("SceneDelegate still installs the plugin instance before the page loads", () => {
    const scene = read("SceneDelegate.swift")
    expect(scene).toContain("let qca = FlybotsQcaPlugin()")
    expect(scene).toContain("bridge?.registerPluginInstance(qca)")
  })

  test("stream frames are emitted on the a2aFrame channel", () => {
    expect(read("FlybotsQcaPlugin.swift")).toContain('notifyListeners("a2aFrame"')
  })

  test("the new Swift files are compiled into the app target", () => {
    const pbx = readFileSync(new URL("../ios/App/App.xcodeproj/project.pbxproj", import.meta.url), "utf8")
    for (const file of ["A2aTransport.swift", "A2aImport.swift", "A2aLanRoute.swift"]) {
      const ref = pbx.match(new RegExp(`([A-F0-9]{24}) /\\* ${file} \\*/ = \\{isa = PBXFileReference`, "u"))
      expect(ref).not.toBeNull()
      expect(pbx).toContain(`path = ${file};`)
      expect(pbx).toContain(`${ref![1]} /* ${file} */,`) // a child of the App group
      const build = pbx.match(new RegExp(`([A-F0-9]{24}) /\\* ${file} in Sources \\*/ = \\{isa = PBXBuildFile; fileRef = ${ref![1]}`, "u"))
      expect(build).not.toBeNull()
      expect(pbx).toContain(`${build![1]} /* ${file} in Sources */,`)
    }
  })

  test("the camera usage description explains the QR scan", () => {
    expect(read("Info.plist")).toContain("NSCameraUsageDescription")
    expect(read("Info.plist")).toContain("NSLocalNetworkUsageDescription")
  })
})

describe("the typed guard covers the A2A credential fields", () => {
  test("forbiddenKeys includes key, pin and the transport fields", () => {
    const plugin = read("FlybotsQcaPlugin.swift")
    const block = plugin.slice(plugin.indexOf("forbiddenKeys"), plugin.indexOf("func guardTyped"))
    for (const key of ["key", "pin", "authorization", "origin", "url", "headers"]) {
      expect(block).toContain(`"${key}"`)
    }
  })

  test("every A2A method runs the typed guard before anything else", () => {
    const plugin = read("FlybotsQcaPlugin.swift")
    for (const method of methods) {
      const start = plugin.indexOf(`@objc func ${method}(`)
      expect(start).toBeGreaterThan(-1)
      const body = plugin.slice(start, start + 400)
      expect(body).toContain("guard guardTyped(call) else { return }")
    }
  })
})

describe("the native transport keeps the credential boundary", () => {
  test("the Bearer key is attached natively from the Keychain", () => {
    const transport = read("A2aTransport.swift")
    expect(transport).toContain('request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")')
    expect(transport).toContain("KeychainStore.a2aKeyAccount(botId)")
    expect(transport).toContain("KeychainStore.a2aPinAccount(botId)")
  })

  test("the implemented A2A version 1.0 is attached natively on every request", () => {
    const transport = read("A2aTransport.swift")
    // The vendored wire implements A2A 1.0 only; the shim never forwards the
    // card's declared version, so prepared() must attach 1.0 itself — before
    // the request is returned, covering both one-shot requests and streams.
    const start = transport.indexOf("private func prepared(")
    expect(start).toBeGreaterThan(-1)
    const body = transport.slice(start, transport.indexOf("return (request, pin)", start))
    expect(body).toContain('request.setValue("1.0", forHTTPHeaderField: "A2A-Version")')
  })

  test("the URL is rebuilt from the stored agentUrl plus a validated path", () => {
    const transport = read("A2aTransport.swift")
    expect(transport).toContain("record.agentUrl + path")
    expect(transport).toContain("A2aConnection.isValidPath(path)")
    expect(transport).toContain('url.scheme?.lowercased() == "https"')
  })

  test("a pin mismatch cancels the TLS challenge; redirects are refused", () => {
    const transport = read("A2aTransport.swift")
    expect(transport).toContain("NSURLAuthenticationMethodServerTrust")
    expect(transport).toContain("A2aPin.matches(certificateDER:")
    expect(transport).toContain("completionHandler(.cancelAuthenticationChallenge, nil)")
    expect(transport).toContain("willPerformHTTPRedirection")
    expect(transport).toContain("completionHandler(nil)")
  })

  test("response bodies stay bounded to 8 MiB; SSE streams accumulate up to 64 MiB", () => {
    const transport = read("A2aTransport.swift")
    expect(transport).toContain("8 * 1024 * 1024")
    expect(transport).toContain("64 * 1024 * 1024")
    expect(transport).toContain("maxBytes: A2aTaskDelegate.maxStreamBytes")
  })

  test("stream bytes leave as base64 chunks with end and fail kinds", () => {
    const transport = read("A2aTransport.swift")
    expect(transport).toContain('"kind": "chunk"')
    expect(transport).toContain('"kind": "end"')
    expect(transport).toContain('"kind": "fail"')
    expect(transport).toContain("chunkBase64")
    expect(transport).toContain("base64EncodedString()")
  })

  test("cancel tears down the stream task", () => {
    const transport = read("A2aTransport.swift")
    expect(transport).toContain("func cancelStream(")
    expect(transport).toContain("task.cancel()")
  })

  test("a duplicate stream id is refused before any session or task is built", () => {
    const transport = read("A2aTransport.swift")
    const start = transport.indexOf("func stream(")
    expect(start).toBeGreaterThan(-1)
    const body = transport.slice(start, transport.indexOf("private func takeStream"))
    const duplicate = body.indexOf("already open")
    const build = body.indexOf("dataTask(with:")
    expect(duplicate).toBeGreaterThan(-1)
    expect(build).toBeGreaterThan(-1)
    // A URLSession retains its delegate until invalidated: building first and
    // throwing afterwards would leak the session-delegate pair.
    expect(duplicate).toBeLessThan(build)
  })

  test("stream completion invalidates the session even when the transport is gone", () => {
    const transport = read("A2aTransport.swift")
    const at = transport.indexOf("delegate.onComplete = { [weak self] result in")
    expect(at).toBeGreaterThan(-1)
    const body = transport.slice(at)
    const gone = body.match(/guard let self else \{([^}]*)\}/u)
    expect(gone).not.toBeNull()
    // URLSession retains its delegate until invalidated: a completion that
    // finds the transport deallocated must still release the session.
    expect(gone![1]).toContain("session.finishTasksAndInvalidate()")
  })

  test("onComplete is synchronized between the writing thread and the delegate queue", () => {
    const transport = read("A2aTransport.swift")
    const start = transport.indexOf("final class A2aTaskDelegate")
    const body = transport.slice(start, transport.indexOf("// MARK: - transport"))
    expect(body).toContain("completeLock")
    expect(body).toContain("private var _onComplete")
    // didCompleteWithError reads the slot once, under the lock.
    expect(body).toContain("let complete = onComplete")
  })

  test("the request result carries status, headers and body only — never a key or pin", () => {
    const transport = read("A2aTransport.swift")
    expect(transport).toContain('"bodyBase64"')
    expect(transport).not.toContain('"key":')
    expect(transport).not.toContain('"pin":')
  })
})

describe("the native import stores secrets and returns a bot view only", () => {
  test("the common scanner and pasteboard route invitations to the native PM book", () => {
    const plugin = read("FlybotsQcaPlugin.swift")
    expect(plugin).toContain("self.importAgent(text)")
    expect(plugin).toContain("self.importAgent(self.a2aImport.paste())")
    expect(plugin).toContain("PMCard.isInvitation(text)")
    expect(plugin).toContain('return ["pmOpened": true, "contactId": id]')
    expect(plugin).toContain("try a2aImport.importConnection(text)")
  })

  test("paste reads the system pasteboard; scan uses the QR metadata output", () => {
    const source = read("A2aImport.swift")
    expect(source).toContain("UIPasteboard.general.string")
    expect(source).toContain("AVCaptureSession")
    expect(source).toContain("AVCaptureMetadataOutput")
    expect(source).toContain(".qr")
  })

  test("camera denial is actionable and points at paste", () => {
    const plugin = read("FlybotsQcaPlugin.swift")
    const at = plugin.indexOf('"camera_denied"', plugin.indexOf("@objc func a2aScan("))
    expect(at).toBeGreaterThan(-1)
    const message = plugin.slice(Math.max(0, at - 300), at)
    expect(message.toLowerCase()).toContain("paste")
  })

  test("the parser recognizes QCA Forward card URLs on both official hosts before JSON parsing", () => {
    const source = read("A2aImport.swift")
    expect(source).toContain('"api.qoder.com"')
    expect(source).toContain('"api.qoder.com.cn"')
    expect(source).toContain('"/api/v1/forward/templates/"')
    expect(source).toContain('"/a2a/agent-card.json"')
    expect(source).toContain('"qca_forward_card"')
    expect(source).toContain("Connect Qoder")
    expect(source).toContain("Flybots Share")
    // parse consults the card check before it tries to read a Share connection.
    const start = source.indexOf("static func parse(")
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, source.indexOf("static func botId", start))
    expect(body).toContain("qcaForwardCard")
  })

  test("first-time import stages the connection without writing credentials or a ready bot", () => {
    const source = read("A2aImport.swift")
    const start = source.indexOf("func importConnection(")
    const finish = source.indexOf("func finish(", start)
    const stage = source.slice(start, finish)
    expect(stage).toContain('"pendingId"')
    expect(stage).not.toContain("keys.set(")
    expect(stage).not.toContain("store.replace(")
    const commit = source.slice(finish, source.indexOf("func paste()", finish))
    expect(commit.indexOf("guard change.verified")).toBeGreaterThan(-1)
    expect(commit.indexOf("guard change.verified")).toBeLessThan(commit.indexOf("keys.set("))
  })

  test("key and pin are stored in the Keychain under the derived bot id", () => {
    const source = read("A2aImport.swift")
    expect(source).toContain("KeychainStore.a2aKeyAccount(parsed.botId)")
    expect(source).toContain("KeychainStore.a2aPinAccount(parsed.botId)")
    expect(source).toContain("keys.set(")
  })

  test("KeychainStore names the a2a key and pin accounts", () => {
    const keychain = read("KeychainStore.swift")
    expect(keychain).toContain("static func a2aKeyAccount(")
    expect(keychain).toContain("static func a2aPinAccount(")
  })

  test("iOS permits IP-address A2A shares without a global ATS exception", () => {
    const plist = read("Info.plist")
    expect(plist).toMatch(/<key>NSAppTransportSecurity<\/key>\s*<dict>\s*<key>NSAllowsLocalNetworking<\/key>\s*<true\/>/)
    const exceptions = plist.slice(plist.indexOf("<key>NSExceptionDomains</key>"), plist.indexOf("<key>NSLocalNetworkUsageDescription</key>"))
    for (const range of ["0.0.0.0/0", "::/0"]) {
      expect(exceptions.split(`<key>${range}</key>`)[1]).toMatch(/^\s*<dict>\s*<key>NSExceptionAllowsInsecureHTTPLoads<\/key>\s*<true\/>/)
    }
    expect(plist).not.toContain("NSAllowsArbitraryLoads")
  })

  test("the bot view is the only import result and holds no secret", () => {
    const source = read("A2aImport.swift")
    const start = source.indexOf("static func view(")
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, source.indexOf("}", start))
    for (const key of ["id", "kind", "name", "host", "agentUrl", "description", "streaming", "state"]) {
      expect(body).toContain(`"${key}"`)
    }
    expect(body).not.toContain('"key"')
    expect(body).not.toContain('"pin"')
    expect(source).toContain('["bot": A2aStore.view(record), "pendingId":')
  })

  test("remove deletes the pin before the key and the record only after both", () => {
    const source = read("A2aImport.swift")
    const start = source.indexOf("func remove(_ botId: String) throws")
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, start + 900)
    const pin = body.indexOf("keys.remove(KeychainStore.a2aPinAccount(botId))")
    const key = body.indexOf("keys.remove(KeychainStore.a2aKeyAccount(botId))")
    const record = body.indexOf("store.remove(botId)")
    expect(pin).toBeGreaterThan(-1)
    expect(key).toBeGreaterThan(-1)
    expect(record).toBeGreaterThan(-1)
    // A partial failure must stay recoverable by a re-import, never hide the bot.
    expect(pin).toBeLessThan(key)
    expect(key).toBeLessThan(record)
  })

  test("the scanner delivers its result only after the presentation has finished", () => {
    const source = read("A2aImport.swift")
    const scanner = source.slice(source.indexOf("final class A2aScannerViewController"))
    expect(scanner).toContain("override func viewDidAppear")
    // Delivery is gated on appearance: dismissing mid-present can swallow the
    // dismiss completion and hang the caller's continuation forever.
    expect(scanner).toContain("guard appeared, hasPendingResult else { return }")
    const finishStart = scanner.indexOf("private func finish(")
    expect(finishStart).toBeGreaterThan(-1)
    const finish = scanner.slice(finishStart, scanner.indexOf("\n    }", finishStart))
    // finish records the result; it never invokes the dismiss/resume closure itself.
    expect(finish).not.toContain("result?(")
    expect(finish).toContain("deliverIfReady()")
  })

  test("disappearing stops the camera unconditionally; a late start stops itself", () => {
    const source = read("A2aImport.swift")
    const scanner = source.slice(source.indexOf("final class A2aScannerViewController"))
    const at = scanner.indexOf("override func viewDidDisappear")
    expect(at).toBeGreaterThan(-1)
    const disappear = scanner.slice(at, scanner.indexOf("\n    }", at))
    expect(disappear).toContain("disappeared = true")
    expect(disappear).toContain("stopRunning()")
    // isRunning reads false while startRunning is still in flight; gating the
    // stop on it would leave the camera running after the screen goes away.
    expect(disappear).not.toContain("isRunning")
    // The async start block stops the session itself when the scan finished
    // (or the view disappeared) while startRunning was in flight.
    const startAt = scanner.indexOf("session.startRunning()")
    expect(startAt).toBeGreaterThan(-1)
    const after = scanner.slice(startAt, scanner.indexOf("\n        }", startAt))
    expect(after).toContain("finished")
    expect(after).toContain("disappeared")
    expect(after).toContain("session.stopRunning()")
    // Start and stop share one serial queue, so a stop dispatched during a
    // blocking startRunning runs after it, never concurrently with it.
    expect(scanner.slice(Math.max(0, startAt - 300), startAt)).toContain("sessionQueue.async")
    expect(disappear).toContain("sessionQueue.async")
  })

  test("startRunning is skipped once the scanner has finished", () => {
    const source = read("A2aImport.swift")
    const at = source.indexOf("session.startRunning()")
    expect(at).toBeGreaterThan(-1)
    const block = source.slice(Math.max(0, at - 200), at)
    expect(block).toContain("finished")
  })
})

// Behavioral verification: typecheck the real sources, then run the pure
// logic in the Swift interpreter (the signed toolchain binary; freshly linked
// test binaries are SIGKILLed on some managed machines). Skipped — static
// checks still apply — without a toolchain.
let hasSwift = false
try {
  hasSwift = process.platform === "darwin" && Bun.spawnSync(["swiftc", "--version"], { stdout: "pipe", stderr: "pipe" }).exitCode === 0
    && Bun.spawnSync(["swift", "--version"], { stdout: "pipe", stderr: "pipe" }).exitCode === 0
} catch { /* no Swift toolchain on PATH */ }

const sha256Hex = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex")
const agentUrl = "https://peer.example:47822"
const expectedBotId = "a2a-" + sha256Hex(agentUrl).slice(0, 32)

/** One self-signed certificate: its whole-cert fingerprint (the desktop pin)
 *  and its SPKI sha256, both computed independently by Node's crypto. */
function pinVector(dir: string, kind: "rsa" | "ec"): { derBase64: string; certPin: string; spkiPin: string } {
  const cert = join(dir, `${kind}.pem`)
  const key = join(dir, `${kind}-key.pem`)
  const newkey = kind === "rsa" ? ["-newkey", "rsa:2048"] : ["-newkey", `ec:${join(dir, "ec-params.pem")}`]
  if (kind === "ec") {
    execFileSync("/usr/bin/openssl", ["ecparam", "-name", "prime256v1", "-out", join(dir, "ec-params.pem")], { stdio: "ignore" })
  }
  execFileSync("/usr/bin/openssl", [
    "req", "-x509", ...newkey, "-nodes", "-days", "3650", "-subj", "/CN=Flybots A2A Test",
    "-keyout", key, "-out", cert,
  ], { stdio: "ignore", timeout: 30_000 })
  const x509 = new X509Certificate(readFileSync(cert))
  const spki = x509.publicKey.export({ type: "spki", format: "der" }) as Buffer
  return {
    derBase64: x509.raw.toString("base64"),
    certPin: x509.fingerprint256.replaceAll(":", "").toLowerCase(),
    spkiPin: sha256Hex(spki),
  }
}

const swiftHarness = (port: number, vectors: { rsa: ReturnType<typeof pinVector>; ec: ReturnType<typeof pinVector> }): string => String.raw`
import Foundation
import CryptoKit

var failures = 0
func check(_ condition: Bool, _ name: String) {
    if condition { print("ok - " + name) } else { failures += 1; print("FAIL - " + name) }
}

let validKey = "vlu_" + String(repeating: "a", count: 43)
let validPin = String(repeating: "a1", count: 32)
func connection(_ url: String, name: String = "Peer", key: String = validKey, pin: String = validPin, format: String = "flybots.a2a.v1") -> String {
    let object: [String: Any] = ["format": format, "name": name, "agentUrl": url, "key": key, "pin": pin]
    return String(data: try! JSONSerialization.data(withJSONObject: object), encoding: .utf8)!
}

// Connection parsing mirrors desktop readConnection.
let parsed = try? A2aConnection.parse(connection("https://peer.example:47822"))
check(parsed != nil, "a valid connection parses")
check(parsed?.name == "Peer", "the name survives")
check(parsed?.agentUrl == "https://peer.example:47822", "the address survives")
check(parsed?.key == validKey && parsed?.pin == validPin, "key and pin stay native")
check(parsed?.botId == "${expectedBotId}", "botId is a2a- + the first 32 hex of sha256(agentUrl)")
check(A2aConnection.botId(forAgentUrl: "https://peer.example:47822") == "${expectedBotId}", "botId derivation is direct")
check((try? A2aConnection.parse(connection("https://peer.example:47822/")))?.agentUrl == "https://peer.example:47822", "trailing slashes are stripped like the desktop URL rule")
check((try? A2aConnection.parse(connection("https://peer.example", name: "  Peer  ")))?.name == "Peer", "the name is trimmed")
check((try? A2aConnection.parse(connection("https://peer.example:47822/base")))?.agentUrl == "https://peer.example:47822/base", "an address path is kept")

check((try? A2aConnection.parse(connection("http://peer.example:47822"))) == nil, "http is refused, even for loopback")
check((try? A2aConnection.parse(connection("http://127.0.0.1:47822"))) == nil, "http loopback is refused too (desktop readConnection rule)")
check((try? A2aConnection.parse(connection("https://peer.example", pin: ""))) == nil, "a missing pin is refused")
check((try? A2aConnection.parse(connection("https://peer.example", pin: String(repeating: "g", count: 64)))) == nil, "a non-hex pin is refused")
check((try? A2aConnection.parse(connection("https://peer.example", pin: String(repeating: "a", count: 63)))) == nil, "a short pin is refused")
check((try? A2aConnection.parse(connection("https://peer.example", key: "vlu_short"))) == nil, "a malformed key is refused")
check((try? A2aConnection.parse(connection("https://peer.example", format: "flybots.a2a.v2"))) == nil, "an unknown format is refused")
check((try? A2aConnection.parse(connection("https://peer.example", name: "   "))) == nil, "a blank name is refused")
check((try? A2aConnection.parse(connection("https://peer.example", name: String(repeating: "x", count: 81)))) == nil, "an overlong name is refused")
check((try? A2aConnection.parse("not json")) == nil, "non-JSON text is refused")
check((try? A2aConnection.parse(String(repeating: "x", count: 8193))) == nil, "oversize text is refused")
check((try? A2aConnection.parse(connection("https://user:pass@peer.example"))) == nil, "userinfo in the address is refused")
check((try? A2aConnection.parse(connection("https://peer.example?x=1"))) == nil, "a query is refused")
check((try? A2aConnection.parse(connection("https://peer.example#frag"))) == nil, "a fragment is refused")

// QCA Forward card URLs: their own actionable refusal, never the generic paste error.
func parseFailure(_ text: String) -> QcaFailure? {
    do { _ = try A2aConnection.parse(text); return nil } catch { return error as? QcaFailure }
}
let qcaCard = "https://api.qoder.com/api/v1/forward/templates/tpl_9f2/a2a/agent-card.json?identity_id=id_7"
let cardFailure = parseFailure(qcaCard)
check(cardFailure?.code == "qca_forward_card", "a QCA Forward card URL gets its own refusal code")
check(cardFailure?.message.contains("Qoder Cloud Agent card") == true, "the card refusal names what was pasted")
check(cardFailure?.message.contains("Connect Qoder") == true && cardFailure?.message.contains("Flybots Share") == true, "the card refusal points at Connect Qoder and the Share entry")
check(parseFailure("https://api.qoder.com.cn/api/v1/forward/templates/tpl_9f2/a2a/agent-card.json?identity_id=id_7")?.code == "qca_forward_card", "the cn official host is recognized too")
check(parseFailure("  " + qcaCard + "\n")?.code == "qca_forward_card", "surrounding whitespace does not hide the card URL")
check(parseFailure("https://evil.example/api/v1/forward/templates/t/a2a/agent-card.json")?.code == "invalid_request", "a lookalike host keeps the generic refusal")
check(parseFailure("https://api.qoder.com.evil.example/api/v1/forward/templates/t/a2a/agent-card.json")?.code == "invalid_request", "a suffix-lookalike host keeps the generic refusal")
check(parseFailure("http://api.qoder.com/api/v1/forward/templates/t/a2a/agent-card.json")?.code == "invalid_request", "http is not the official card origin")
check(parseFailure("https://api.qoder.com/api/v1/forward/templates/t/a2a/other.json")?.code == "invalid_request", "a different document keeps the generic refusal")
check(parseFailure("https://api.qoder.com/api/v1/sessions/t/a2a/agent-card.json")?.code == "invalid_request", "a different API path keeps the generic refusal")

// Address changes never change an established identity.
let oldUrl = "https://10.21.18.20:47822/a2a/agents/Peer_1"
let nextUrl = "https://10.21.18.34:47822/a2a/agents/Peer_1"
let oldBot = try! A2aConnection.parse(connection(oldUrl))
let heldRecord = A2aStore.Record(id: oldBot.botId, name: "Peer", agentUrl: oldUrl, description: "")
let otherPin = String(repeating: "b2", count: 32)
func destination(_ url: String, _ pin: String = validPin, record: A2aStore.Record = heldRecord) throws -> String {
    try A2aConnection.destination(A2aConnection.parse(connection(url, pin: pin)), records: [record]) { _ in validPin }.botId
}
check((try? destination(nextUrl)) == oldBot.botId, "a new IP reuses the bot and its conversations")
check((try? destination(nextUrl.replacingOccurrences(of: "47822", with: "52000"))) == oldBot.botId, "a re-scan can change port")
check((try? destination(oldUrl, otherPin)) == nil, "a QR cannot replace the pin for the same address")
check((try? destination(nextUrl, otherPin)) != oldBot.botId, "a different pin does not rebind a conversation")
check((try? destination(nextUrl.lowercased())) != oldBot.botId, "agent paths are case-sensitive")
let movedBot = A2aStore.Record(id: oldBot.botId, name: "Moved", agentUrl: nextUrl, description: "")
let reused = try? destination(oldUrl, otherPin, record: movedBot)
check(reused != nil && reused != oldBot.botId, "DHCP reuse cannot collide with a moved bot's original id")
check((A2aStore.view(heldRecord)["agentUrl"] as? String) == (A2aStore.view(movedBot)["agentUrl"] as? String), "the SDK keeps a stable origin")

let change = A2aReplacement(oldBot)
check(change.permits(method: "GET", path: "/.well-known/agent-card.json", body: nil), "candidate permits a card read")
check(!change.permits(method: "POST", path: "", body: #"{"method":"SendMessage"}"#), "candidate refuses submissions")
check(change.permits(method: "POST", path: "", body: #"{"method":"ListTasks","params":{"contextId":"flybots-key-check","pageSize":1}}"#), "candidate allows only a read-only credential check")
let success = Data(#"{"result":{"tasks":[]}}"#.utf8)
change.observeCheck(status: 401, data: success)
change.observeCheck(status: 200, data: Data(#"{"error":{"code":-32603}}"#.utf8))
check(!change.verified, "failed authentication and RPC errors leave the original credentials intact")
change.observeCheck(status: 200, data: success)
check(change.verified, "empty successful list authenticates a replacement")
change.observeCheck(status: 200, data: Data(#"{"result":{}}"#.utf8))
check(!change.verified, "a malformed response clears any previous proof")
change.observeCheck(status: 200, data: Data(#"{"result":{"tasks":[{}]}}"#.utf8))
check(!change.verified, "a task without an id cannot authenticate a replacement")

let peer = A2aLanRoute(oldUrl, pin: validPin)!
check(peer.name == "fb-fb24ba7f27c740afd7fde10e.local", "mDNS label matches the desktop vector")
check(A2aLanRoute(oldUrl, pin: "") == nil, "no discovery without a pin")
for invalid in ["http://10.21.18.20:47822", "https://10.21.18.20", "https://10.21.18.20:1023", "https://10.21.18.20:65536",
                "https://127.0.0.1:47822", "https://169.254.1.1:47822", "https://224.0.0.1:47822", "https://0.0.0.0:47822",
                "https://[::1]:47822", "https://host.local:47822", "https://user@10.21.18.20:47822"] {
    check(A2aLanRoute(invalid + "/a2a/agents/test", pin: validPin) == nil, "only explicit high-port IPv4 shares are movable: " + invalid)
}
for path in ["/", "/other/agent", "/a2a/agents/..", "/a2a/agents/x/y", "/a2a/agents/b%2Fc", "/a2a/agents/a?b"] {
    check(A2aLanRoute("https://10.21.18.20:47822" + path, pin: validPin) == nil, "only exact agent paths are movable")
}
func onLan(_ ip: String) -> Bool {
    A2aLanRoute.onLink(ip, address: 0x0a151201, mask: 0xffffff00)
}
check(onLan("10.21.18.34"), "a unicast neighbor is eligible")
for invalid in ["10.21.18.0", "10.21.18.255", "10.21.18.1", "10.21.19.34", "127.0.0.1", "not-an-ip"] {
    check(!onLan(invalid), "non-neighbors are refused")
}
let direct = try? await peer.resolve(lookup: { _ in fatalError("unexpected lookup") }, local: onLan, probe: { host, port, pin, queue, done in
    queue.async { done(.verified) }
    return {}
})
check(direct == "10.21.18.20", "a fast original connection never waits for discovery")
let moved = try? await peer.resolve(lookup: { name in
    name == "fb-fb24ba7f27c740afd7fde10e.local" ? ["10.21.19.99", "10.21.18.34", "10.21.18.34"] : []
}, local: onLan, probe: { host, port, pin, queue, done in
    precondition(port == 47822 && pin == String(repeating: "a1", count: 32) && onLan(host))
    // Old address belongs to another certificate. Only the new pinned address wins.
    queue.async { done(host == "10.21.18.34" ? .verified : .mismatch) }
    return {}
})
check(moved == "10.21.18.34", "valid pin recovers an IP move after a mismatch on the old address")
let refused = try? await peer.resolve(lookup: { _ in ["10.21.18.34"] }, local: onLan, probe: { _, _, _, queue, done in
    queue.async { done(.mismatch) }
    return {}
})
check(refused == nil, "mDNS cannot authorize a peer with a mismatched pin")

// A real TLS peer on the test machine. Only the probe is called here;
// route selection above disallows loopback in actual shared connections.
func liveProbe(_ pin: String) async throws -> String {
    try await withCheckedThrowingContinuation { result in
        let race = A2aRouteRace(pin: pin, port: ${port}, probe: A2aRouteRace.probe, result: result)
        race.queue.async {
            race.start("127.0.0.1")
            race.lookupFinished()
            race.queue.asyncAfter(deadline: .now() + .seconds(5)) { race.finish(nil) }
        }
    }
}
let liveHost = try? await liveProbe("${vectors.rsa.certPin}")
check(liveHost == "127.0.0.1", "the real NWConnection authenticates a self-signed peer")
var wrongCertificate: String?
do { _ = try await liveProbe("${vectors.ec.certPin}") } catch { wrongCertificate = (error as? QcaFailure)?.code }
check(wrongCertificate == "pin_mismatch", "the real NWConnection refuses a different leaf (code: " + (wrongCertificate ?? "none") + ")")

// Path validation: the path can never move the request to another origin.
check(A2aConnection.isValidPath(""), "an empty path is valid (the agent card root)")
check(A2aConnection.isValidPath("/.well-known/agent-card.json"), "an absolute path is valid")
check(!A2aConnection.isValidPath("relative"), "a relative path is refused")
check(!A2aConnection.isValidPath("https://evil.example"), "a full URL is refused as a path")
check(!A2aConnection.isValidPath("//evil.example"), "a protocol-relative path is refused")
check(!A2aConnection.isValidPath("/a\nb"), "a newline in the path is refused")
check(!A2aConnection.isValidPath("/a b"), "a space in the path is refused")
check(!A2aConnection.isValidPath("/a#b"), "a fragment in the path is refused")
check(!A2aConnection.isValidPath("?x=1"), "a bare query is refused as a path")
check(!A2aConnection.isValidPath("/a?x=1"), "a query in the path is refused (TS shim parity)")

// botId shape.
check(A2aConnection.isBotId("${expectedBotId}"), "a derived bot id is accepted")
check(!A2aConnection.isBotId("a2a-" + String(repeating: "g", count: 32)), "a non-hex bot id is refused")
check(!A2aConnection.isBotId("qca-bot"), "a QCA bot id is refused")

// Certificate pins: the desktop whole-cert fingerprint AND the SPKI sha256.
let rsaDER = Data(base64Encoded: "${vectors.rsa.derBase64}")!
check(A2aPin.matches(certificateDER: rsaDER, pin: "${vectors.rsa.certPin}"), "the desktop whole-cert pin matches (RSA)")
check(A2aPin.matches(certificateDER: rsaDER, pin: "${vectors.rsa.spkiPin}"), "the SPKI sha256 pin matches (RSA)")
check(!A2aPin.matches(certificateDER: rsaDER, pin: String(repeating: "0", count: 64)), "a wrong pin is refused (RSA)")
check(A2aPin.subjectPublicKeyInfo(rsaDER).map { A2aPin.sha256Hex($0) } == "${vectors.rsa.spkiPin}", "the SPKI walk extracts exactly the SubjectPublicKeyInfo (RSA)")
let ecDER = Data(base64Encoded: "${vectors.ec.derBase64}")!
check(A2aPin.matches(certificateDER: ecDER, pin: "${vectors.ec.certPin}"), "the desktop whole-cert pin matches (EC)")
check(A2aPin.matches(certificateDER: ecDER, pin: "${vectors.ec.spkiPin}"), "the SPKI sha256 pin matches (EC)")
check(!A2aPin.matches(certificateDER: ecDER, pin: String(repeating: "0", count: 64)), "a wrong pin is refused (EC)")
check(!A2aPin.matches(certificateDER: Data([0x00, 0x01, 0x02]), pin: "${vectors.rsa.certPin}"), "a malformed certificate never matches")
check(A2aPin.subjectPublicKeyInfo(Data([0x00, 0x01, 0x02])) == nil, "garbage DER has no SPKI")

// Byte caps: request/response bodies stay at 8 MiB; an SSE stream may
// accumulate up to 64 MiB before it is cut off with an actionable failure.
check(A2aTaskDelegate.maxResponseBytes == 8 * 1024 * 1024, "the response-body cap stays 8 MiB")
check(A2aTaskDelegate.maxStreamBytes == 64 * 1024 * 1024, "the SSE cumulative cap is 64 MiB")

let capSession = URLSession(configuration: .ephemeral)
let capTask = capSession.dataTask(with: URL(string: "https://peer.example")!)
func capFailure(_ delegate: A2aTaskDelegate) -> QcaFailure? {
    var failure: QcaFailure?
    delegate.onComplete = { if case .failure(let error) = $0 { failure = error as? QcaFailure } }
    delegate.urlSession(capSession, task: capTask, didCompleteWithError: nil)
    return failure
}

// Only transient URL errors can trigger another subscription.
for (reason, expected): (URLError.Code, String) in [(.networkConnectionLost, "unavailable"), (.timedOut, "unavailable"),
                                                   (.cancelled, "cancelled"), (.serverCertificateUntrusted, "transport_error")] {
    let delegate = A2aTaskDelegate(pin: validPin)
    var code: String?
    delegate.onComplete = { if case .failure(let error) = $0 { code = (error as? QcaFailure)?.code } }
    delegate.urlSession(capSession, task: capTask, didCompleteWithError: URLError(reason))
    check(code == expected, "native SSE retry classification " + expected)
}

// Injected small cap: exactly maxBytes is delivered, one more byte cuts off.
var chunks: [Data] = []
let tiny = A2aTaskDelegate(pin: validPin, maxBytes: 16) { chunks.append($0) }
tiny.urlSession(capSession, dataTask: capTask, didReceive: Data(repeating: 0x61, count: 16))
check(chunks.map { $0.count }.reduce(0, +) == 16, "bytes up to the injected cap are delivered")
tiny.urlSession(capSession, dataTask: capTask, didReceive: Data([0x61]))
check(chunks.map { $0.count }.reduce(0, +) == 16, "the byte past the cap is never delivered")
let tinyFailure = capFailure(tiny)
check(tinyFailure?.code == "response_too_large", "overflow fails with response_too_large")
check(tinyFailure?.message.contains("cut off") == true && tinyFailure?.message.contains("Reopen the stream") == true, "the stream overflow message is actionable")

// A buffered response still refuses more than 8 MiB.
let buffered = A2aTaskDelegate(pin: validPin)
buffered.urlSession(capSession, dataTask: capTask, didReceive: Data(repeating: 0x62, count: A2aTaskDelegate.maxResponseBytes))
check(buffered.bufferedData.count == A2aTaskDelegate.maxResponseBytes, "a response of exactly 8 MiB is kept")
buffered.urlSession(capSession, dataTask: capTask, didReceive: Data([0x62]))
let bufferedFailure = capFailure(buffered)
check(bufferedFailure?.code == "response_too_large", "an over-8-MiB response body is still refused")
check(bufferedFailure?.message.contains("8 MiB") == true && bufferedFailure?.message.contains("smaller request") == true, "the response overflow message is actionable")

// The stream cap: 64 MiB accumulate, the next byte cuts the stream off.
var streamed = 0
let capped = A2aTaskDelegate(pin: validPin, maxBytes: A2aTaskDelegate.maxStreamBytes) { streamed += $0.count }
capped.urlSession(capSession, dataTask: capTask, didReceive: Data(repeating: 0x63, count: A2aTaskDelegate.maxStreamBytes))
check(streamed == A2aTaskDelegate.maxStreamBytes, "a stream accumulates up to 64 MiB")
capped.urlSession(capSession, dataTask: capTask, didReceive: Data([0x63]))
check(streamed == A2aTaskDelegate.maxStreamBytes, "the byte past 64 MiB is never delivered")
let cappedFailure = capFailure(capped)
check(cappedFailure?.code == "response_too_large", "an over-64-MiB stream is cut off")
check(cappedFailure?.message.contains("64 MiB") == true && cappedFailure?.message.contains("Reopen the stream") == true, "the 64 MiB stream failure is actionable")
capSession.finishTasksAndInvalidate()

// The bot view is the only JS-visible shape.
let record = A2aStore.Record(id: "${expectedBotId}", name: "Peer", agentUrl: "https://peer.example:47822", description: "")
let view = A2aStore.view(record)
check(Set(view.keys) == Set(["id", "kind", "name", "host", "agentUrl", "description", "streaming", "state"]), "the bot view carries no key or pin")
check(view["kind"] as? String == "a2a" && view["state"] as? String == "ready" && view["streaming"] as? Bool == false, "the view reports a ready non-streaming a2a bot")
check((view["agentUrl"] as? String)?.contains(".invalid/agent") == true, "SDK origin is virtual")
check(!String(describing: view).contains("peer.example"), "real endpoint stays native")
check(A2aStore.host(of: "https://peer.example") == "peer.example", "the default port is not shown")
check(A2aStore.host(of: "https://peer.example:443") == "peer.example", "the explicit https default port is not shown")
check(A2aStore.host(of: "https://[::1]:47822") == "[::1]:47822", "an IPv6 host keeps its brackets and port")

// A duplicate stream id is refused before any session is built. The injected
// factory counts builds: a session created and then thrown away would retain
// its delegate until invalidate — a leak the old check-after-build order had.
let transport = A2aTransport(store: A2aStore())
var builtSessions = 0
transport.makeSession = { config, delegate in
    builtSessions += 1
    return URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
}
let probeSession = URLSession(configuration: .ephemeral)
let probeTask = probeSession.dataTask(with: URL(string: "https://peer.example")!)
transport.streams["dup-probe"] = A2aTransport.LiveStream(botId: "${expectedBotId}", task: probeTask, session: probeSession)
var duplicateCode: String?
do {
    try await transport.stream(botId: "${expectedBotId}", path: "", method: "GET", body: nil, contentType: nil, streamId: "dup-probe")
} catch { duplicateCode = (error as? QcaFailure)?.code }
check(duplicateCode == "invalid_request", "a duplicate stream id is rejected with invalid_request")
check(builtSessions == 0, "the duplicate rejection builds no session (no session-delegate leak)")
check(transport.streams.count == 1 && transport.streams["dup-probe"] != nil, "the original stream entry is untouched")
transport.cancelStream("dup-probe")
check(transport.streams.isEmpty, "cancel removes the stream entry")
probeSession.finishTasksAndInvalidate()

if failures > 0 { print("FAILURES: \(failures)"); exit(1) }
print("ALL OK")
`

describe("the native Swift logic behaves as specified", () => {
  test.skipIf(!hasSwift)("connection parsing, botId, path rules and pin matching pass a real Swift run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "flybots-a2a-swift-"))
    try {
      const vectors = { rsa: pinVector(dir, "rsa"), ec: pinVector(dir, "ec") }
      const app = fileURLToPath(appRoot)
      // QcaClient supplies QcaFailure/QcaIds; QcaAttachment is its dependency.
      const sources = ["QcaClient.swift", "KeychainStore.swift", "QcaAttachment.swift", "A2aImport.swift", "A2aTransport.swift", "A2aLanRoute.swift", "AccountSession.swift"]
        .map(file => join(app, file))
      const cache = ["-module-cache-path", join(dir, "modules")]
      const typecheck = Bun.spawnSync(["swiftc", "-typecheck", ...cache, ...sources], { stdout: "pipe", stderr: "pipe" })
      expect(typecheck.exitCode, typecheck.stderr.toString()).toBe(0)
      let bytes = 0
      const listener = createServer({ key: readFileSync(join(dir, "rsa-key.pem")), cert: readFileSync(join(dir, "rsa.pem")) },
        socket => {
          socket.on("error", () => {})
          socket.on("data", data => { bytes += data.length })
        })
      try {
        await new Promise<void>((resolve, reject) => {
          listener.once("error", reject)
          listener.listen(0, "127.0.0.1", resolve)
        })
        const address = listener.address()
        if (!address || typeof address === "string") throw new Error("No TLS fixture address")
        const combined = sources.map(file => readFileSync(file, "utf8")).join("\n") + swiftHarness(address.port, vectors)
        writeFileSync(join(dir, "main.swift"), combined)
        const run = Bun.spawn(["swift", ...cache, join(dir, "main.swift")], { stdout: "pipe", stderr: "pipe" })
        const [code, out, errors] = await Promise.all([run.exited, new Response(run.stdout).text(), new Response(run.stderr).text()])
        expect(code, out + errors).toBe(0)
        expect(out).toContain("ALL OK")
        expect(out).not.toContain("FAIL")
        expect(bytes, "A route probe must not transmit any HTTP data").toBe(0)
      } finally { listener.close() }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 240_000)
})
