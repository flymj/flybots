import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const hasSwift = process.platform === "darwin"
  && Bun.spawnSync(["swiftc", "--version"], { stdout: "pipe", stderr: "pipe" }).exitCode === 0
  && Bun.spawnSync(["swift", "--version"], { stdout: "pipe", stderr: "pipe" }).exitCode === 0

const harness = String.raw`
var failures = 0
func check(_ ok: Bool, _ label: String) {
    if !ok {
        print("FAIL: \(label)")
        failures += 1
    }
}

// 1. Mid-turn refresh returning server-side taskId ("run_1:u") must NOT duplicate active submission ("sub-1").
do {
    var state = PMHubThreadState()
    state.messages.append(PMHubChatMsg(id: "sub-1", role: "ROLE_USER", text: "hello mac", delivery: "sending"))
    PMHubReconciler.beginActiveTurn(&state, submission: "sub-1")
    state.activeTaskId = "run_1"
    state.activeAcceptedByPeer = true
    state.messages[0].delivery = "working"

    PMHubReconciler.mergeHistory(&state, remote: [
        PMHubChatMsg(id: "run_1:u", role: "ROLE_USER", text: "hello mac"),
    ])
    let users = state.messages.filter { $0.role == "ROLE_USER" }
    check(users.count == 1, "taskId refresh keeps exactly 1 user bubble, got \(users.count)")
    check(users.first?.delivery == "working", "working delivery status preserved on matched remote row")
}

// 2. Older peer / Aerie returning opaque server ID ("srv_1:u" / "srv_1:a") without taskId,
//    plus racing refresh BEFORE completeTurn, must keep 1 user + 1 agent bubble AND preserve trace.
do {
    var state = PMHubThreadState()
    state.messages.append(PMHubChatMsg(id: "sub-1", role: "ROLE_USER", text: "continue", delivery: "sending"))
    PMHubReconciler.beginActiveTurn(&state, submission: "sub-1")
    state.activeAcceptedByPeer = true
    state.messages[0].delivery = "working"

    // Refresh while working sees srv_1:u (no taskId).
    PMHubReconciler.mergeHistory(&state, remote: [
        PMHubChatMsg(id: "srv_1:u", role: "ROLE_USER", text: "continue"),
    ])
    check(state.messages.filter { $0.role == "ROLE_USER" }.count == 1, "opaque server ID refresh keeps 1 user bubble")

    // Racing refresh sees srv_1:a BEFORE pm.poll finishes.
    PMHubReconciler.mergeHistory(&state, remote: [
        PMHubChatMsg(id: "srv_1:u", role: "ROLE_USER", text: "continue"),
        PMHubChatMsg(id: "srv_1:a", role: "ROLE_AGENT", text: "done"),
    ])
    let trace = [PMHubTraceItem(id: "t1", kind: "tool", label: "search", detail: nil, status: "running", at: 100)]
    PMHubReconciler.completeTurn(&state, submission: "sub-1", reply: "done", rawTrace: trace)
    PMHubReconciler.resetActiveTurn(&state)

    check(state.messages.filter { $0.role == "ROLE_USER" }.count == 1, "post-complete keeps 1 user bubble")
    check(state.messages.filter { $0.role == "ROLE_AGENT" }.count == 1, "post-complete does not append duplicate agent reply")
    check(state.messages.first(where: { $0.role == "ROLE_AGENT" })?.trace?.first?.status == "done", "trace settled and attached in place")

    // Subsequent refresh still preserves trace.
    PMHubReconciler.mergeHistory(&state, remote: [
        PMHubChatMsg(id: "srv_1:u", role: "ROLE_USER", text: "continue"),
        PMHubChatMsg(id: "srv_1:a", role: "ROLE_AGENT", text: "done"),
    ])
    check(state.messages.first(where: { $0.role == "ROLE_AGENT" })?.trace?.first?.label == "search", "subsequent refresh preserves trace")

    // 3. Sending the exact same text ("continue") a SECOND time must keep 2 distinct user messages.
    state.messages.append(PMHubChatMsg(id: "sub-2", role: "ROLE_USER", text: "continue", delivery: "sending"))
    PMHubReconciler.beginActiveTurn(&state, submission: "sub-2")
    state.activeAcceptedByPeer = true
    PMHubReconciler.mergeHistory(&state, remote: [
        PMHubChatMsg(id: "srv_1:u", role: "ROLE_USER", text: "continue"),
        PMHubChatMsg(id: "srv_1:a", role: "ROLE_AGENT", text: "done"),
        PMHubChatMsg(id: "srv_2:u", role: "ROLE_USER", text: "continue"),
    ])
    check(state.messages.filter { $0.role == "ROLE_USER" }.count == 2, "second identical turn keeps 2 user bubbles")

    // 4. Queuing a third identical text while turn 2 is active keeps 3 user bubbles.
    state.queue.append(PMHubQueuedSend(submission: "sub-3", text: "continue", enqueuedAt: 200))
    state.messages.append(PMHubChatMsg(id: "sub-3", role: "ROLE_USER", text: "continue", delivery: "queued"))
    PMHubReconciler.mergeHistory(&state, remote: [
        PMHubChatMsg(id: "srv_1:u", role: "ROLE_USER", text: "continue"),
        PMHubChatMsg(id: "srv_1:a", role: "ROLE_AGENT", text: "done"),
        PMHubChatMsg(id: "srv_2:u", role: "ROLE_USER", text: "continue"),
    ])
    check(state.messages.filter { $0.role == "ROLE_USER" }.count == 3, "queued third identical message preserved alongside active turn")
}

// 5. App-scope isolation: outbound frames always declare flybots, and only flybots peers pass the read filter.
do {
    var frame = PMHubScope.scoped(["type": "sync_pms"])
    check(frame["appScope"] as? String == "flybots", "WS frames carry the appScope field")
    frame = PMHubScope.scoped(["type": "auth", "appScope": "aerie"])
    check(frame["appScope"] as? String == "flybots", "scope declaration cannot be overridden by callers")

    func makePeer(kind: String, scope: String?) -> PMHubPeerEntry {
        var obj: [String: Any] = [
            "pmId": "pm_\(kind)", "username": "u", "name": "n", "clientKind": kind,
            "hostname": "h", "publicKey": "pk", "endpoints": [], "online": true, "updatedAt": 1,
        ]
        if let scope { obj["appScope"] = scope }
        let data = try! JSONSerialization.data(withJSONObject: obj)
        return try! JSONDecoder().decode(PMHubPeerEntry.self, from: data)
    }

    check(PMHubScope.isFlybotsPeer(makePeer(kind: "flybots", scope: nil)), "legacy flybots peer without appScope is kept")
    check(!PMHubScope.isFlybotsPeer(makePeer(kind: "desktop", scope: nil)), "legacy aerie desktop peer is dropped")
    check(!PMHubScope.isFlybotsPeer(makePeer(kind: "aerie-ios", scope: nil)), "legacy aerie-ios peer is dropped")
    check(!PMHubScope.isFlybotsPeer(makePeer(kind: "", scope: nil)), "unknown-kind peer fails closed")
    check(!PMHubScope.isFlybotsPeer(makePeer(kind: "flybots", scope: "aerie")), "server appScope overrides spoofed clientKind")
    check(PMHubScope.isFlybotsPeer(makePeer(kind: "desktop", scope: "flybots")), "server appScope rescues mislabeled clientKind")
    check(!PMHubScope.isFlybotsPeer(makePeer(kind: "flybots", scope: "")), "empty server appScope fails closed")
    check(!PMHubScope.isFlybotsPeer(makePeer(kind: "flybots", scope: "legacy")), "legacy-scope entry fails closed")

    check(PMHubScope.formatHostLabel("office-m5-pro.local") == "office-m5-pro", "strips .local from hostname")
    check(PMHubScope.formatHostLabel("  Studio-Mac.LOCAL ") == "Studio-Mac", "case-insensitive .local stripping")

    func makeHostPeer(host: String, online: Bool) -> PMHubPeerEntry {
        let obj: [String: Any] = [
            "pmId": "pm_mac::flyclaw", "username": "u", "name": "flyclaw", "clientKind": "flybots",
            "appScope": "flybots", "hostname": host, "publicKey": "pk", "endpoints": [], "online": online, "updatedAt": 1,
        ]
        let data = try! JSONSerialization.data(withJSONObject: obj)
        return try! JSONDecoder().decode(PMHubPeerEntry.self, from: data)
    }

    let onlineContact = PMHubScope.contactPayload(for: makeHostPeer(host: "office-m5-pro.local", online: true))
    check(onlineContact["hostname"] as? String == "office-m5-pro", "online contact carries cleaned hostname")
    check(onlineContact["status"] as? String == "office-m5-pro \u{00B7} P2P", "online status includes computer name")

    let offlineContact = PMHubScope.contactPayload(for: makeHostPeer(host: "home-mac.local", online: false))
    check(offlineContact["hostname"] as? String == "home-mac", "offline contact preserves cleaned hostname")
    check((offlineContact["status"] as? String)?.contains("home-mac") == true, "offline status keeps computer name")
}

if failures > 0 { print("FAILURES: \(failures)"); exit(1) }
print("ALL OK")
`

describe("PmHub.swift reconciliation", () => {
  test("all PM Hub Swift sources are registered in the iOS Xcode project", () => {
    const pbx = readFileSync(fileURLToPath(new URL("../ios/App/App.xcodeproj/project.pbxproj", import.meta.url)), "utf8")
    for (const file of ["PmTransport.swift", "PmHistory.swift", "PmLinksView.swift", "PmHub.swift"]) {
      expect(pbx).toContain(`/* ${file} in Sources */`)
      expect(pbx).toContain(`path = ${file};`)
    }
  })

  test.skipIf(!hasSwift)("deduplicates active server-ID refreshes and racing replies without dropping repeated identical sends", () => {
    const dir = mkdtempSync(join(tmpdir(), "flybots-pmhub-swift-"))
    try {
      const sourcePath = fileURLToPath(new URL("../ios/App/App/PmHub.swift", import.meta.url))
      const source = readFileSync(sourcePath, "utf8")
      const start = source.indexOf("// MARK: - PMHubReconciler (pure)")
      const end = source.indexOf("// MARK: - End PMHubReconciler")
      expect(start).toBeGreaterThan(-1)
      expect(end).toBeGreaterThan(start)
      const snippet = source.slice(start, end)
      const entryStart = source.indexOf("struct PMHubPeerEntry")
      const entryEnd = source.indexOf("private struct PMHubSession")
      expect(entryStart).toBeGreaterThan(-1)
      expect(entryEnd).toBeGreaterThan(entryStart)
      const entrySnippet = source.slice(entryStart, entryEnd)
      const mainSwift = `import Foundation\ntypealias PMObject = [String: Any]\n\n${entrySnippet}\n${snippet}\n\n${harness}`
      writeFileSync(join(dir, "main.swift"), mainSwift)
      const cache = ["-module-cache-path", join(dir, "modules")]
      const run = Bun.spawnSync(["swift", ...cache, join(dir, "main.swift")], { stdout: "pipe", stderr: "pipe" })
      expect(run.exitCode, run.stdout.toString() + run.stderr.toString()).toBe(0)
      expect(run.stdout.toString()).toContain("ALL OK")
      expect(run.stdout.toString()).not.toContain("FAIL")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)
})
