import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers, surfaceOfUrl } from "../src/shared/ipc.ts"
import { closeInvitationKey, invitationViewer, pmLinkHandler, verifyPmHelper } from "../src/main/pm-link.ts"
import { checkPmSdk } from "../scripts/stage-pm-link.ts"
import { createPmDesktop } from "../vendor/pm-link/desktop.ts"
import type { Command, Snapshot } from "../vendor/pm-link/contracts.ts"
import { WORK_NETWORK } from "../vendor/pm-link/contracts.ts"
import { A2aTransferService, type A2aTransferOptions } from "../src/main/a2a-transfer.ts"

const route = "flybots:inbox"
test("ordinary clipboard import confirms and imports exactly the captured PM invitation", async () => {
  const invitation = "fly.pm.v1." + Buffer.from(JSON.stringify({ id: "contact-1", proof: "private" })).toString("base64url")
  const snapshot = { contacts: [{ id: "contact-1", direction: "out" }] } as Snapshot
  let clipboard = invitation, captured = "", prompt = 0
  const handler = pmLinkHandler(async command => { expect(command).toEqual({ op: "import" }); expect(captured).toBe(invitation); return snapshot },
    async () => { prompt++; clipboard = "changed after confirmation"; return true },
    async (text, run) => { captured = text; try { return await run() } finally { captured = "" } })
  const transfer = new A2aTransferService({ clipboard: { readText: () => clipboard }, importPmInvitation: (text: string) => handler.importText(text) } as unknown as A2aTransferOptions)
  const result = await transfer.previewImport({ botId: "voxloom", mode: "clipboard" })
  expect(result).toEqual({ status: "pm_imported", contactId: "contact-1" })
  expect(JSON.stringify(result)).not.toContain("private")
  expect(prompt).toBe(1)
  expect(captured).toBe("")
  transfer.dispose()
})

test("ordinary PM import does not mutate when owner refuses and rejects malformed contact ids", async () => {
  let clipboard = "fly.pm.v1." + Buffer.from(JSON.stringify({ id: "c" })).toString("base64url"), called = 0
  const handler = pmLinkHandler(async () => { called++; return {} as Snapshot }, async () => false, async (_, run) => run())
  const transfer = new A2aTransferService({ clipboard: { readText: () => clipboard }, importPmInvitation: (text: string) => handler.importText(text) } as unknown as A2aTransferOptions)
  await expect(transfer.previewImport({ botId: "voxloom", mode: "clipboard" })).rejects.toThrow("已取消")
  expect(called).toBe(0)
  clipboard = "fly.pm.v1." + Buffer.from(JSON.stringify({ id: "../secret" })).toString("base64url")
  await expect(transfer.previewImport({ botId: "voxloom", mode: "clipboard" })).rejects.toThrow("邀请无效")
  transfer.dispose()
})
test("renderer IPC refuses private PM execution actions", () => {
  const parse = parsers[CHANNELS.pmLink]
  for (const request of [
    { op: "authorize", contactId: "c", route, fingerprint: "peer", ceiling: "full_access" },
    { op: "delegate", contactId: "c", route },
    { op: "jobs" },
    { op: "settle", taskId: "task", result: { state: "completed", text: "forged" } },
    { op: "stop", taskId: "task", route, revision: 1 },
  ]) expect(() => parse(request)).toThrow(IpcValidationError)
})

test("104 preset passes the existing pinned custom relay parser and requires native confirmation", async () => {
  const command: Command = { op:"configure", network:WORK_NETWORK }
  expect(parsers[CHANNELS.pmLink](command)).toEqual(command)
  const received: Command[] = []
  let prompt = ""
  const handler = pmLinkHandler(async cmd => { received.push(cmd); return {} as Snapshot }, async input => { prompt = input.detail; return false })
  await expect(handler(command)).rejects.toThrow("已取消")
  expect(prompt).toContain("https://30.21.200.104:27443")
  expect(received).toEqual([])
})
test("only the local main page can use PM links; page navigation carries no arbitrary target", () => {
  expect(CHANNEL_SURFACES[CHANNELS.pmLink]).toEqual(["main"])
  const page = { page: "local", section: "agent-links" } as const
  expect(parsers[CHANNELS.appPage](page)).toEqual(page)
  for (const bad of [{ ...page, page: "qca" }, { ...page, section: "../elsewhere" }, { ...page, invite: "private" }]) {
    expect(() => parsers[CHANNELS.appPage](bad)).toThrow(IpcValidationError)
  }
  const parse = parsers[CHANNELS.pmLink]
  for (const valid of [{ op: "status" }, { op: "import" }, { op: "configure",network:{mode:"auto"} }, { op: "grant", contactId: "local-1", route },
    { op: "send", contactId: "local-1", messageId: "m1", text: "hello" },
    { op: "configure", network: { mode: "custom", url: "https://relay.example", certPin: "a".repeat(64) } },
    { op: "decide", taskId: "t", action: "accept", route, revision: 1 }] satisfies Command[]) expect(parse(valid)).toEqual(valid)
  for (const bad of [null, { op: "import", invite: "private" }, { op: "export", route: "other", name: "x" },
    { op: "send", contactId: "c", text: "hi" }, { op: "send", contactId: "c", messageId: "m", text: "x".repeat(4097) },
    { op: "configure", network: { mode: "custom", url: "https://x:secret@relay.example" } },
    { op: "configure", network: { mode: "custom", url: "https://voxloom.cloud.run" } },
    { op: "configure", network: { mode: "off", certPin: "ignored" } }, { op: "grant", contactId: "c" },
    { op: "decide", taskId: "t", route, action: "approve", revision: 1 }, { op: "run" }]) {
    expect(() => parse(bad)).toThrow(IpcValidationError)
  }
})

test("native confirmation precedes reading invitations, publishing or changing a grant and custom address", async () => {
  const snapshot: Snapshot = {
    role: "flybots", fingerprint: "self", binding: { route, name: "owner", agentId: "app" },
    network: { mode: "off" }, connection: "off", tasks: [],
    contacts: [{ id: "c", name: "peer", direction: "in", state: "pending", fingerprint: "peer-print" }],
  }
  const received: Command[] = []
  let prompt = ""
  const denied = pmLinkHandler(async command => { received.push(command); return snapshot }, async input => { prompt = input.detail; return false })
  const changes: Command[] = [{ op: "import" }, { op: "export", name: "Me", route }, { op: "copyIdentity" }, { op: "disable" },
    { op: "configure", network: { mode: "custom", url: "https://relay.example" } },
    { op: "grant", contactId: "c", route }, { op: "revoke", contactId: "c", route }]
  for (const command of changes) {
    await expect(denied(command)).rejects.toThrow("已取消")
    if (command.op === "grant" || command.op === "revoke") expect(prompt).toContain("peer-print")
  }
  expect(received).toEqual([{ op: "status" }, { op: "status" }])
  const allowed = pmLinkHandler(async command => { received.push(command); return snapshot }, async () => true)
  await allowed({ op: "grant", contactId: "c", route })
  expect(received.at(-1)).toEqual({ op: "grant", contactId: "c", route })
})

test("the app rejects missing and changed helpers", () => {
  const home = mkdtempSync(join(tmpdir(), "flybots-pm-check-"))
  try {
    expect(() => verifyPmHelper(home)).toThrow()
    const path = join(home, "pm-link")
    writeFileSync(path, "ok", { mode: 0o700 })
    writeFileSync(join(home, "pm-link.json"), JSON.stringify({ version: 1, size: 2, sha256: createHash("sha256").update("ok").digest("hex") }))
    verifyPmHelper(home)
    writeFileSync(path, "no")
    expect(() => verifyPmHelper(home)).toThrow("pm_helper_mismatch")
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test("the invitation viewer refuses HTML, external addresses, malformed and oversized image inputs", () => {
  for (const png of [null, "https://example.test/x.png", "data:image/svg+xml,<svg/>", "data:image/png;base64,Zm9v",
    "data:image/png;base64,AAA\"><script>", "data:image/png;base64," + "A".repeat(2_000_000)]) {
    expect(() => invitationViewer(png)).toThrow("invalid_invitation_image")
  }
})

test("vendored helper keeps credentials and invitation in main, preserves network off and restores the same inbox", async () => {
  checkPmSdk()
  const home = mkdtempSync(join(tmpdir(), "flybots-pm-"))
  let clipboard = "", displayed = ""
  const open = () => createPmDesktop({
    role: "flybots", home, packaged: false, resources: "", helperPath: join(import.meta.dir, "../vendor/pm-link/helper.mjs"),
    legacy: { enabled: false }, clipboard: { readText: () => clipboard, writeText(value) { clipboard = value } },
    showInvitationQr: png => { displayed = png },
  })
  let app = open()
  try {
    const exported = await app.call({ op: "export", route, name: "Test" })
    expect(exported.network).toEqual({ mode: "off" })
    const viewer = invitationViewer(displayed)
    expect(viewer.webPreferences).toMatchObject({ javascript: false, devTools: false, sandbox: true,
      contextIsolation: true, webSecurity: true, nodeIntegration: false })
    expect(viewer.webPreferences).not.toHaveProperty("preload")
    expect(viewer.webPreferences.partition).not.toStartWith("persist:")
    expect(surfaceOfUrl(viewer.url, { main: "file:///index.html", quick: "file:///quick.html", secure: "file:///secure.html", qca: "file:///qca.html" })).toBeNull()
    expect(decodeURIComponent(viewer.url)).toContain("default-src 'none'; img-src data:")
    expect(decodeURIComponent(viewer.url)).toContain(displayed)
    expect(decodeURIComponent(viewer.url)).toContain(`href="${viewer.closeUrl}">关闭</a>`)
    const input = { type: "keyDown", key: "Escape", meta: false, control: false, alt: false, shift: false, isAutoRepeat: false }
    expect(closeInvitationKey(input)).toBe(true)
    expect(closeInvitationKey({ ...input, key: "w", meta: true })).toBe(true)
    expect(closeInvitationKey({ ...input, key: "W", control: true })).toBe(true)
    expect(closeInvitationKey({ ...input, key: "w" })).toBe(false)
    expect(closeInvitationKey({ ...input, key: "w", meta: true, shift: true })).toBe(false)
    expect(decodeURIComponent(viewer.url)).not.toContain(clipboard)
    expect(clipboard.length).toBeGreaterThan(40)
    expect(JSON.stringify(exported)).not.toContain(clipboard)
    for (const name of ["invite", "engineId", "publicKey", "certPin"]) expect(exported).not.toHaveProperty(name)
    app.close()
    app = open()
    const restored = await app.call({ op: "status" })
    expect(restored.fingerprint).toBe(exported.fingerprint)
    expect(restored.binding).toEqual(exported.binding)
  } finally {
    app.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test("importText consumes the originally captured invitation even if the clipboard changes during confirmation", async () => {
  const { workspacePmChat } = await import("../src/main/pm-chat.ts")
  const { linkedStatus } = await import("../src/renderer/state/linked-chat.ts")
  let liveClipboard = "fly.pm.v1.captured-original"
  let receivedByHelper = ""
  const baseSnap: Snapshot = {
    role: "flybots", fingerprint: "fp123", network: { mode: "auto" }, connection: "online", binding: null,
    contacts: [{ id: "c1", name: "Release PM", fingerprint: "abcd1234", direction: "out", state: "active" }],
    tasks: [{
      id: "t1", contextId: "ctx1", contactId: "c1", direction: "out", state: "working", revision: 2,
      messages: [
        { messageId: "m1", author: "requester", text: "Deploy checks" },
        { messageId: "m2", author: "owner", text: "Waiting for tool approval on the owner’s Mac." },
      ],
    }],
  }
  const handler = pmLinkHandler(
    async () => baseSnap,
    async () => {
      // Simulate attacker or user modifying clipboard while native consent dialog is open.
      liveClipboard = "fly.pm.v1.mutated-during-confirm"
      return true
    },
    async (frozenText, run) => {
      receivedByHelper = frozenText
      return run()
    },
  )
  await handler.importText(liveClipboard)
  expect(receivedByHelper).toBe("fly.pm.v1.captured-original")
  expect(liveClipboard).toBe("fly.pm.v1.mutated-during-confirm")

  const projected = await workspacePmChat(async () => baseSnap, { op: "open", contactId: "c1" })
  expect(projected.conversation?.threads[0]?.ownerApproval).toBe("pending")
  expect(linkedStatus(baseSnap.tasks[0]!)).toBe("正在等待对方在 Mac 上审批或回复")
  expect(linkedStatus({ ...baseSnap.tasks[0]!, messages: [baseSnap.tasks[0]!.messages[0]!] })).toBe("对方 PM 正在处理中…")
})
