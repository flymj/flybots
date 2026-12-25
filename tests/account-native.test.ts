// The native side of the Flybots account (ios/App/App/AccountSession.swift): where the password and the sign-in may go, and which Agent API
// routes the page may call. Static assertions run everywhere; where a Swift toolchain exists the real sources run against a small server.
import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const appRoot = new URL("../ios/App/App/", import.meta.url)
const read = (file: string): string => readFileSync(new URL(file, appRoot), "utf8")
const methods = ["accountState", "accountSignIn", "accountSignOut"] as const

describe("the account bridge", () => {
  test("the plugin and its macro list every method, and each runs the typed guard first", () => {
    const plugin = read("FlybotsQcaPlugin.swift"), macro = read("FlybotsQcaPlugin.m")
    for (const method of methods) {
      expect(plugin).toContain(`CAPPluginMethod(name: "${method}", returnType: CAPPluginReturnPromise)`)
      expect(macro).toContain(`CAP_PLUGIN_METHOD(${method}, CAPPluginReturnPromise)`)
      const start = plugin.indexOf(`@objc func ${method}(_ call: CAPPluginCall)`)
      expect(start).toBeGreaterThan(-1)
      expect(plugin.slice(start, start + 200)).toContain("guard guardTyped(call) else { return }")
    }
    const forbidden = plugin.slice(plugin.indexOf("forbiddenKeys"), plugin.indexOf("func guardTyped"))
    for (const key of ["password", "secret", "server", "key", "origin", "url", "headers"]) expect(forbidden).toContain(`"${key}"`)
  })

  test("the page learns names only, never the address or the sign-in", () => {
    const session = read("AccountSession.swift")
    const view = session.slice(session.indexOf("var view: [String: Any]"), session.indexOf("// MARK: signing in and out"))
    expect(view).toContain('"server": record.name, "username": record.username')
    expect(view).not.toMatch(/origin|token|serverId|userId/u)
  })

  test("the sign-in sheet starts with the code, and what is scanned goes to the native session only", () => {
    const sheet = read("AccountSignInView.swift"), plugin = read("FlybotsQcaPlugin.swift")
    expect(sheet).toContain("@State private var withPassword = false")
    const signIn = plugin.slice(plugin.indexOf("@objc func accountSignIn("), plugin.indexOf("@objc func accountSignOut("))
    expect(signIn).toContain("self.account.signIn(code: code)")
    expect(signIn).not.toMatch(/call\.(?:resolve|reject)\([^)]*(?:code|text)\b/u)
    expect(signIn.match(/call\.resolve\(/gu)).toHaveLength(1)
    expect(signIn).toContain("call.resolve(self.account.view)")
  })

  test("the new files are compiled into the app target", () => {
    const pbx = readFileSync(new URL("../ios/App/App.xcodeproj/project.pbxproj", import.meta.url), "utf8")
    for (const file of ["AccountSession.swift", "AccountSignInView.swift"]) {
      const ref = pbx.match(new RegExp(`([A-F0-9]{24}) /\\* ${file} \\*/ = \\{isa = PBXFileReference`, "u"))
      expect(ref).not.toBeNull()
      expect(pbx).toContain(`${ref![1]} /* ${file} */,`)
      const build = pbx.match(new RegExp(`([A-F0-9]{24}) /\\* ${file} in Sources \\*/ = \\{isa = PBXBuildFile; fileRef = ${ref![1]}`, "u"))
      expect(build).not.toBeNull()
      expect(pbx).toContain(`${build![1]} /* ${file} in Sources */,`)
    }
  })
})

const harness = (port: number): string => String.raw`
final class Memory: SecretStore {
    var held: [String: String] = [:]
    func string(for account: String) throws -> String? { held[account] }
    func set(_ value: String, for account: String) throws { held[account] = value }
    func remove(_ account: String) throws { held[account] = nil }
}
var failed = 0
func check(_ ok: Bool, _ what: String) { if !ok { failed += 1; print("FAIL " + what) } }
for (typed, want) in [
    ("https://bots.example.com", "https://bots.example.com"), ("bots.example.com/", "https://bots.example.com"),
    ("192.168.1.20", "http://192.168.1.20:47825"), ("30.1.2.3:8080", "http://30.1.2.3:8080"), ("[fd00::1]", "http://[fd00::1]:47825"),
    ("http://mac.local", "http://mac.local"), ("http://nas:47825", "http://nas:47825"), ("172.32.1.1", "https://172.32.1.1"),
    ("http://8.8.8.8", "-"), ("http://bots.example.com", "-"), ("http://nas.lan", "-"), ("http://10.0.0.1.evil.com", "-"),
    ("https://a:b@x.com", "-"), ("https://x.com/path", "-"), ("https://x.com?q", "-"), ("ftp://x.com", "-"), ("", "-"),
] { check(((try? AccountServer.origin(typed)) ?? "-") == want, "address " + typed) }
// The vector that voxloom and the desktop check too.
for typed in ["R2M0-2501-081G-819F", " r2mo 25oi o8lg 819f\n"] {
    let code = try? AccountCode.parse(typed)
    check(code?.origin == "http://192.168.1.20:47825" && code?.secret == "04106105", "code " + typed)
}
let named = try? AccountCode.parse("https://bots.example.com/#0410-6105")
check(named?.origin == "https://bots.example.com" && named?.secret == "04106105", "code with an address")
for typed in ["", "R2M0-2501-081G-819G", "R2M0-2501-081G", "R2M0-2501-081G-819U", "http://8.8.8.8/#0410-6105", "https://x.com/#0410", "https://x.com/path#0410-6105", "https://x.com"] {
    check((try? AccountCode.parse(typed)) == nil, "refused code " + typed)
}
for (method, path) in [
    ("GET", "/meta"), ("GET", "/agents"), ("GET", "/conversations?limit=200"), ("GET", "/conversations/agent.x/runs?limit=50"),
    ("GET", "/runs/a%3Ab/events"), ("POST", "/runs"), ("POST", "/runs/x/reply"), ("POST", "/runs/x/approvals/y"), ("POST", "/changes/x"),
] { check(AccountServer.permits(method: method, path: path), "allowed " + method + " " + path) }
for (method, path) in [
    ("POST", "/agents"), ("GET", "/agents/x"), ("GET", "/computers"), ("DELETE", "/computers/x"), ("POST", "/uploads"), ("POST", "/changes"),
    ("POST", "/agents/a/b/a2a-invite"), ("GET", "/runs/../agents"), ("GET", "/runs/%2E%2e"), ("GET", "//evil.com"), ("GET", "/meta#x"),
    ("GET", "/metax"), ("GET", "/meta\n"),
] { check(!AccountServer.permits(method: method, path: path), "refused " + method + " " + path) }

@MainActor func live() async throws {
    let origin = "http://127.0.0.1:${port}"
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("flybots-account-\(UUID()).json")
    defer { try? FileManager.default.removeItem(at: file) }
    let keys = Memory(), session = AccountSession(keys: keys, deviceName: "Test phone", fileURL: file)
    func request() async throws -> URLRequest {
        try await session.request(method: "GET", path: "/agents", body: nil, contentType: nil, lastEventId: nil)
    }
    func code(_ work: () async throws -> Void) async -> String {
        do { try await work(); return "none" } catch { return (error as? QcaFailure)?.code ?? "other" }
    }
    check(await code { _ = try await request() } == "account_sign_in_required", "nothing is sent before a sign-in")
    check(await code { try await session.signIn(address: origin, username: "mei", password: "wrong") } == "invalid_request", "wrong password")
    check(keys.held["account-sign-in"] == nil, "a refused sign-in keeps nothing")
    check(await code { try await session.signIn(address: origin, username: "visitor", password: "right") } != "none", "a visitor account is refused")
    check(await code { try await session.signIn(code: origin + "/#0000-0000") } == "invalid_request", "a code that is not open")
    try await session.signIn(code: origin + "/#0410-6105")
    check(session.view["username"] as? String == "mei", "a code says who signs in")
    try await session.signIn(address: origin, username: "mei", password: "right")
    check(session.view["state"] as? String == "signed_in" && session.view["server"] as? String == "Study", "the view names the server")
    check(!keys.held.values.contains { $0.contains("right") }, "the password is not kept")
    // The first sign-in of this server ends soon: the next request after a fresh start renews it.
    let again = AccountSession(keys: keys, deviceName: "Test phone", fileURL: file)
    let renewed = try await again.request(method: "GET", path: "/agents", body: nil, contentType: nil, lastEventId: nil)
    check(renewed.value(forHTTPHeaderField: "Authorization") == "Bearer vlu_" + String(repeating: "b", count: 43), "renewed near its end")
    check(renewed.url?.absoluteString == origin + "/api/agent/v1/agents", "the address comes from native state")
    again.observe(renewed, status: 401)
    check(again.view["state"] as? String == "expired", "a refused sign-in is shown as ended")
    check(await code { _ = try await again.request(method: "GET", path: "/agents", body: nil, contentType: nil, lastEventId: nil) } == "account_sign_in_required", "an ended sign-in is not sent again")
    // Another server at the same address gets nothing.
    _ = try await URLSession.shared.data(from: URL(string: origin + "/swap")!)
    let moved = AccountSession(keys: keys, deviceName: "Test phone", fileURL: file)
    check(await code { _ = try await moved.request(method: "GET", path: "/agents", body: nil, contentType: nil, lastEventId: nil) } == "server_changed", "another server is noticed")
    try await moved.signOut()
    check(keys.held["account-sign-in"] == nil && moved.view["state"] as? String == "signed_out", "signing out forgets the sign-in")
}
try await live()
print(failed == 0 ? "ALL OK" : "FAILED \(failed)")
`

const hasSwift = process.platform === "darwin" && Bun.spawnSync(["swiftc", "--version"], { stdout: "pipe", stderr: "pipe" }).exitCode === 0

describe("the native account logic behaves as specified", () => {
  test.skipIf(!hasSwift)("addresses, routes and the life of a sign-in pass a real Swift run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "flybots-account-swift-"))
    let serverId = "11111111-1111-4111-8111-111111111111"
    const leaked: string[] = []
    const server = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      async fetch(request) {
        const { pathname } = new URL(request.url), sent = request.headers.get("authorization")
        if (pathname === "/swap") { serverId = "22222222-2222-4222-8222-222222222222"; return new Response("ok") }
        if (serverId.startsWith("2") && sent !== null) leaked.push(pathname)
        if (pathname === "/api/auth/v1/server") return Response.json({ serverId, name: "Study", registration: "closed", codes: true })
        if (pathname === "/api/auth/v1/devices" && request.method === "POST") {
          const body = await request.json() as { username: string; password: string; code?: string }
          if (body.code !== undefined) {
            if (body.code !== "04106105" || Object.keys(body).sort().join() !== "code,computer") return Response.json({ code: "code_invalid", message: "" }, { status: 403 })
            return Response.json({ token: `vlu_${"c".repeat(43)}`, expiresAt: Date.now() + 90 * 86_400_000, user: { userId: "u1", username: "mei" } })
          }
          if (body.password !== "right") return Response.json({ code: "invalid_credentials", message: "" }, { status: 401 })
          return Response.json({ token: `vlu_${"a".repeat(43)}`, expiresAt: Date.now() + 3_600_000, user: { userId: "u1", username: body.username }, ...(body.username === "visitor" ? { visitor: true } : {}) })
        }
        if (pathname === "/api/auth/v1/devices/renew") return Response.json({ token: `vlu_${"b".repeat(43)}`, expiresAt: Date.now() + 90 * 86_400_000 })
        if (pathname === "/api/auth/v1/devices/current") return new Response(null, { status: 204 })
        return Response.json({ code: "not_found", message: "" }, { status: 404 })
      },
    })
    try {
      const sources = ["QcaClient.swift", "KeychainStore.swift", "QcaAttachment.swift", "A2aImport.swift", "A2aTransport.swift", "A2aLanRoute.swift", "AccountSession.swift"]
        .map(file => join(fileURLToPath(appRoot), file))
      writeFileSync(join(dir, "main.swift"), sources.map(file => readFileSync(file, "utf8")).join("\n") + harness(server.port!))
      const run = Bun.spawn(["swift", "-module-cache-path", join(dir, "modules"), join(dir, "main.swift")], { stdout: "pipe", stderr: "pipe" })
      const [code, out, errors] = await Promise.all([run.exited, new Response(run.stdout).text(), new Response(run.stderr).text()])
      expect(code, out + errors).toBe(0)
      expect(out).toContain("ALL OK")
      expect(out).not.toContain("FAIL")
      expect(leaked, "the sign-in went to another server").toEqual([])
    } finally {
      server.stop(true)
      rmSync(dir, { recursive: true, force: true })
    }
  }, 240_000)
})
