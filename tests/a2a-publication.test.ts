import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { X509Certificate } from "node:crypto"
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs"
import { createServer } from "node:https"
import { createServer as createNetServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { A2aInviteInfo, AgentBackend, AgentInfo, ChangeInfo } from "../vendor/voxloom-agent-client/src/index.ts"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import * as ipc from "../src/shared/ipc.ts"
import { pinnedFetch, prepareA2aIdentity, readConnection, resolveA2aPort } from "../src/main/a2a-connection.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { A2aTransferService, isPrivateNetworkUrl, suggestedA2aFilename } from "../src/main/a2a-transfer.ts"
import { BackendRegistry, LocalVoxloomBot } from "../src/main/backends.ts"
import { readBundleFile, writeBundleFile } from "../src/main/bundle-files.ts"
import { BundleService } from "../src/main/bundles.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { toAgentView } from "../src/main/project.ts"
import { Runs } from "../src/main/runs.ts"
import { memorySettingsIo, rememberA2aPort, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { KeyHolder } from "../src/main/voxloom-key.ts"
import { sshPeerDescription } from "../src/main/ssh-agent-cards.ts"
import { changeInfo, FakeBackend, FakeBot, fakeSafeStorage, secureDeps } from "./fakes.ts"

test("only the main Flybots window can publish an Agent, import/export A2A, or manage invites and migration", () => {
  for (const ch of [
    ipc.CHANNELS.a2aPublish,
    ipc.CHANNELS.a2aShareRefresh,
    ipc.CHANNELS.a2aShareCopy,
    ipc.CHANNELS.a2aShareSaveFile,
    ipc.CHANNELS.a2aShareCancel,
    ipc.CHANNELS.a2aImport,
    ipc.CHANNELS.a2aImportPreview,
    ipc.CHANNELS.a2aImportConfirm,
    ipc.CHANNELS.a2aImportCancel,
    ipc.CHANNELS.a2aRefreshAgent,
    ipc.CHANNELS.a2aRemoveAgent,
    ipc.CHANNELS.a2aInvitesList,
    ipc.CHANNELS.a2aInvitesRevoke,
    ipc.CHANNELS.a2aMigrateLegacy,
  ]) {
    expect(ipc.CHANNEL_SURFACES[ch]).toEqual(["main"])
  }
  expect(() => ipc.parsers[ipc.CHANNELS.a2aImportConfirm]({ handle: "h1", name: "Peer", allowPrivate: false, key: "secret" })).toThrow()
  const refresh = ipc.parsers[ipc.CHANNELS.a2aShareRefresh]
  const request = { handle: "a".repeat(32), revision: 1 }
  expect(refresh(request)).toEqual(request)
  for (const extra of [{ handle: "bad" }, { revision: -1 }, { revision: 1.1 }, { origin: "https://other" }, { key: "secret" }]) {
    expect(() => refresh({ ...request, ...extra })).toThrow()
  }
  expect(() => ipc.parsers[ipc.CHANNELS.a2aInvitesRevoke]({ botId: "voxloom", tokenId: "bad id" })).toThrow()
  expect(ipc.parsers[ipc.CHANNELS.a2aRefreshAgent]({ botId: "voxloom", ref: "o/peer" })).toEqual({ botId: "voxloom", ref: "o/peer" })
})

test("private SSH card descriptions fit both VoxLoom plain-text profile fields", () => {
  const marker = "d".repeat(32)
  const receipt = sshPeerDescription(marker)
  expect(sshPeerDescription(marker, "Reviews code.")).toBe(`Reviews code. ${receipt}`)
  expect(sshPeerDescription(marker, "  Reviews\n\tcode.\u0000\u0085Handles Unicode.  ")).toBe(`Reviews code. Handles Unicode. ${receipt}`)

  const emojiBoundary = sshPeerDescription(marker, "a".repeat(99) + "😀 follows.")
  expect(emojiBoundary.slice(0, 100)).toBe("a".repeat(99) + " ")
  expect(emojiBoundary.slice(100)).toBe(`😀 follows. ${receipt}`)

  const long = sshPeerDescription(marker, "😀".repeat(400) + " outside the stored intro.")
  expect(long.length).toBeLessThanOrEqual(600)
  expect(long.endsWith(` ${receipt}`)).toBe(true)
  expect(long).not.toMatch(/[\uD800-\uDFFF]/u)
})

test("private SSH import correlates the exact new owned replica when the applied Change omits agent", async () => {
  const fake = new FakeBackend()
  fake.metaValue = { ...fake.metaValue, capabilities: { a2aImport: true, changes: true, changeFields: true } }
  const backend = fake as AgentBackend
  const receipt = { owner: "target-owner", port: 47824, marker: "a".repeat(32), description: "Reviews application code." }
  const summary = { host: "127.0.0.1:47824", auth: "bearer" as const, pinned: true, allowPrivate: false, skills: [] }
  const name = "Assistant @source"
  const row = (id: string, owner = receipt.owner, intro = sshPeerDescription(receipt.marker, receipt.description), host = summary.host): AgentInfo => ({
    ref: `${owner}/${id}`, ownerAccountId: owner, agentId: id, name, revision: 1, access: "owner", kind: "a2a", enabled: true,
    serviceProfile: { intro } as unknown as string,
    a2aSummary: { ...summary, host },
    callable: { submitTask: true, getTask: true, update: true },
  })
  let rows = [row("old-same-description")]
  const proposed = changeInfo({
    tool: "import_a2a_agent_with_key", items: [],
    fields: [{ name: "bearerToken", label: "Key", secret: true }],
  })
  backend.agents = async () => rows
  backend.createChange = async ({ args }) => {
    expect(args?.description).toBe(sshPeerDescription(receipt.marker, receipt.description))
    expect(args?.description).toStartWith("Reviews application code.")
    expect(args?.cardUrl).toBe("https://127.0.0.1:47824/a2a/agents/assistant")
    expect(args).not.toHaveProperty("bearerToken")
    return { change: proposed }
  }
  backend.decideChange = async (_id, input) => {
    expect(input.fields).toEqual({ bearerToken: "temporary-peer-key" })
    rows = [
      ...rows, row("other-no-marker", receipt.owner, "another import"), row("foreign", "foreign-owner"),
      row("public", receipt.owner, sshPeerDescription(receipt.marker), "other.example"), row("wanted"),
    ]
    return { ...proposed, state: "applied" }
  }
  const transfer = new A2aTransferService({
    registry: new BackendRegistry([new FakeBot("target", fake)]),
    sidecar: {} as never, keys: {} as never, bots: {} as never,
    clipboard: { readText: async () => "" },
  })
  const changes: string[] = []
  expect(await transfer.importSshCard("target", name, {
    address: "https://127.0.0.1:47824/a2a/agents/assistant", certPin: "b".repeat(64), key: "temporary-peer-key",
    expiresAt: Date.now() + 10_000_000,
  }, { ...receipt, onChangeId: id => changes.push(id) })).toBe("target-owner/wanted")
  expect(changes).toEqual([proposed.changeId])
})

test("a mismatched TLS fingerprint cannot send the HTTP bearer", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "fb-tls-"))
  const cert = join(directory, "cert.pem")
  const key = join(directory, "key.pem")
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=Flybots", "-out", cert, "-keyout", key], { stdio: "ignore" })
  const certificate = readFileSync(cert)
  let calls = 0
  const server = createServer({ cert: certificate, key: readFileSync(key) }, (req, res) => {
    calls += 1
    res.end(req.headers.authorization === "Bearer example" ? "accepted" : "missing")
  })
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve) })
    const address = server.address()
    if (address === null || typeof address === "string") throw new Error("No TLS address")
    const url = `https://127.0.0.1:${address.port}`
    const init = { headers: { authorization: "Bearer example" }, signal: AbortSignal.timeout(2_000) }
    await expect(pinnedFetch("0".repeat(64))(url, init)).rejects.toThrow("certificate")
    expect(calls).toBe(0)
    const pin = new X509Certificate(certificate).fingerprint256.replaceAll(":", "").toLowerCase()
    expect(await (await pinnedFetch(pin)(url, init)).text()).toBe("accepted")
    expect(calls).toBe(1)
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()) })
    rmSync(directory, { recursive: true, force: true })
  }
})

test("clipboard connections only accept HTTPS addresses and a full fingerprint", () => {
  const connection = { format: "flybots.a2a.v1", name: "Agent", key: `vlu_${"x".repeat(43)}`, pin: "0".repeat(64), agentUrl: "https://192.168.1.5:47822/a2a/agents/agent" }
  expect(readConnection(JSON.stringify(connection)).agentUrl).toBe(connection.agentUrl)
  expect(() => readConnection(JSON.stringify({ ...connection, agentUrl: "http://127.0.0.1:47822" }))).toThrow("Flybots A2A connection")
  expect(() => readConnection(JSON.stringify({ ...connection, pin: "" }))).toThrow("Flybots A2A connection")
})

test("resolveA2aPort uses the preferred port when free and falls back to a free port when occupied", async () => {
  const blocker = createNetServer()
  await new Promise<void>((resolve, reject) => { blocker.once("error", reject); blocker.listen(0, "0.0.0.0", resolve) })
  const addr = blocker.address()
  if (addr === null || typeof addr === "string") throw new Error("No address")
  const occupied = addr.port
  try {
    const fallback = await resolveA2aPort(occupied)
    expect(fallback).not.toBe(occupied)
    expect(fallback).toBeGreaterThan(0)
  } finally {
    await new Promise<void>(resolve => { blocker.close(() => resolve()) })
  }
  const available = await resolveA2aPort(occupied)
  expect(available).toBe(occupied)
})

test("resolveA2aPort falls back when only the loopback address holds the preferred port", async () => {
  const blocker = createNetServer()
  await new Promise<void>((resolve, reject) => { blocker.once("error", reject); blocker.listen(0, "127.0.0.1", resolve) })
  const addr = blocker.address()
  if (addr === null || typeof addr === "string") throw new Error("No address")
  const occupied = addr.port
  try {
    const fallback = await resolveA2aPort(occupied)
    expect(fallback).not.toBe(occupied)
    expect(fallback).toBeGreaterThan(0)
  } finally {
    await new Promise<void>(resolve => { blocker.close(() => resolve()) })
  }
})

test("prepareA2aIdentity uses the given port instead of hardcoding 47822", () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "fb-a2a-id-"))
  try {
    const identity = prepareA2aIdentity(directory, "192.168.1.50", 51234)
    expect(identity?.origin).toBe("https://192.168.1.50:51234")
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("A2aTransferService share holds bearer key out of renderer and supports clipboard copy and 0600 .a2a.json export", async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "fb-a2a-share-"))
  const key = `vlu_${"Z".repeat(43)}`
  const pin = "ab".repeat(32)
  const origin = "https://192.168.1.20:47822"
  const fake = new FakeBackend()
  fake.metaValue = { ...fake.metaValue, capabilities: { ...fake.metaValue.capabilities, a2aSharing: true } }
  const backend = fake as unknown as AgentBackend
  backend.agents = async () => [{
    ref: "o/a", ownerAccountId: "o", agentId: "a", revision: 3, name: "Helper/Bot",
    access: "a2a", serviceProfile: "local", kind: "local", enabled: true, callable: { submitTask: true, getTask: true, update: true },
  }]
  backend.createA2aInvite = async () => ({ address: `${origin}/a2a/agents/a`, key, expiresAt: Date.now() + 86_400_000 })

  const copied: string[] = []
  const savePath = join(dir, suggestedA2aFilename("Helper/Bot"))
  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  const store = new SettingsStore(memorySettingsIo())
  const keys = new BotKeyStore(join(dir, "bot-keys.json"), fakeSafeStorage())
  const bots = new BotsService({ store, keys, registry, runs: new Runs(registry), bot: { keys } })
  const transfer = new A2aTransferService({
    registry,
    sidecar: { view: { state: "running" }, hasChild: true, origin: "http://127.0.0.1:4000", dataDir: undefined } as never,
    keys: { current: () => ({ account: { accountId: "o" } }) } as never,
    bots,
    clipboard: { readText: async () => "" },
    files: {
      chooseSavePath: async () => ({ path: savePath, exists: false }),
      chooseOpenPath: async () => null,
      read: (p, max) => readBundleFile(p, max),
      write: (p, bytes, opts) => writeBundleFile(p, bytes, opts),
    },
    getSharing: () => ({ origin, pin, confirm: async () => true, copy: async (text) => { copied.push(text) } }),
    newHandle: () => "h".repeat(32),
  })

  try {
    const share = await transfer.startShare({ ownerAccountId: "o", agentId: "a" })
    expect(share.status).toBe("ready")
    if (share.status !== "ready") throw new Error("expected ready")
    // The whole outcome stays sanitized: QR pixels are encoded in main, so no key or pin crosses to the renderer.
    expect(JSON.stringify(share)).not.toContain(key)
    expect(JSON.stringify(share)).not.toContain(pin)
    expect(share.automatic).toBe(false)
    expect(share).not.toHaveProperty("origin")
    expect(share).not.toHaveProperty("host")
    expect(transfer.refreshShare(share.handle, share.revision)).toBeNull()
    expect(share.pinFingerprint).toBe("abab:abab:abab:abab")

    await transfer.copyShare(share.handle)
    expect(copied).toHaveLength(1)
    expect(readConnection(copied[0]!).key).toBe(key)
    expect(readConnection(copied[0]!).agentUrl).toBe(`${origin}/a2a/agents/a`)

    const saved = await transfer.saveShareFile(share.handle)
    expect(saved).toEqual({ saved: true, fileName: "Bot.a2a.json" })
    expect(statSync(savePath).mode & 0o777).toBe(0o600)
    expect(readConnection(readFileSync(savePath, "utf8")).key).toBe(key)

    transfer.cancelShare(share.handle)
    await expect(transfer.copyShare(share.handle)).rejects.toThrow("expired or closed")
    backend.createA2aInvite = async () => ({ address: "/a2a/agents/a", key, expiresAt: Date.now() + 60_000 })
    await expect(transfer.startShare({ ownerAccountId: "o", agentId: "a" })).rejects.toThrow("does not match this Flybots listener")
    expect(transfer.shareHandles).toBe(0)
    expect(copied).toHaveLength(1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("A2aTransferService import previews file/clipboard without exposing keys and enforces explicit LAN confirmation", async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "fb-a2a-imp-"))
  const key = `vlu_${"Q".repeat(43)}`
  const pin = "cd".repeat(32)
  const connPath = join(dir, "peer.a2a.json")
  const connJson = JSON.stringify({
    format: "flybots.a2a.v1",
    name: "LAN Peer",
    agentUrl: "https://192.168.1.50:47822/a2a/agents/peer",
    key,
    pin,
  })
  writeBundleFile(connPath, Buffer.from(connJson, "utf8"), { overwrite: false })

  const registry = new BackendRegistry([new FakeBot("voxloom", new FakeBackend())])
  const store = new SettingsStore(memorySettingsIo())
  const keys = new BotKeyStore(join(dir, "bot-keys.json"), fakeSafeStorage())
  const bots = new BotsService({
    store,
    keys,
    registry,
    runs: new Runs(registry),
    bot: {
      keys,
      createBackend: () => ({
        meta: async () => ({ backend: "a2a", product: "Peer", version: "1", api: { a2a: { protocolVersion: "1.0" } }, capabilities: { events: "sse" } }),
        agents: async () => [{ ref: "o/peer", ownerAccountId: "o", agentId: "peer", revision: 1, name: "Peer Name", access: "a2a", serviceProfile: "a2a", kind: "a2a", enabled: true, callable: { submitTask: true, getTask: true, update: true }, description: "Remote peer" }],
        conversationRuns: async () => ({ conversation: { id: "x", agent: { ownerAccountId: "o", agentId: "peer" } }, runs: [] }),
      }) as never,
    },
  })
  let clipboardText = ""
  const transfer = new A2aTransferService({
    registry,
    sidecar: { view: { state: "running" }, hasChild: true, origin: "http://127.0.0.1:4000", dataDir: undefined } as never,
    keys: { current: () => ({ account: { accountId: "o" } }) } as never,
    bots,
    clipboard: { readText: async () => clipboardText },
    files: {
      chooseSavePath: async () => null,
      chooseOpenPath: async () => connPath,
      read: (p, max) => readBundleFile(p, max),
      write: (p, bytes, opts) => writeBundleFile(p, bytes, opts),
    },
    newHandle: () => "i".repeat(32),
  })

  try {
    expect(isPrivateNetworkUrl("https://192.168.1.50:47822/a2a")).toBe(true)
    expect(isPrivateNetworkUrl("https://agent.example.com/a2a")).toBe(false)

    // File preview keeps bearer key in main process and requires allowPrivate confirmation for LAN host.
    const fromFile = await transfer.previewImport({ botId: "voxloom", mode: "file" })
    expect(fromFile.status).toBe("preview")
    expect(JSON.stringify(fromFile)).not.toContain(key)
    if (fromFile.status !== "preview") throw new Error("expected preview")
    expect(fromFile.preview).toMatchObject({
      name: "LAN Peer",
      host: "192.168.1.50:47822",
      pinned: true,
      isPrivateAddress: true,
      keyVerified: true,
      hasKey: true,
    })

    await expect(transfer.confirmImport({ handle: fromFile.preview.handle, name: "Renamed LAN Peer", allowPrivate: false })).rejects.toThrow("explicit confirmation")
    const added = await transfer.confirmImport({ handle: fromFile.preview.handle, name: "Renamed LAN Peer", allowPrivate: true })
    expect(added).toMatchObject({ status: "imported_bot", bot: { name: "Renamed LAN Peer", hasKey: true } })
    expect(transfer.importHandles).toBe(0)

    // URL mode blocks unconfirmed private address immediately; cancelImport drops pending handle.
    await expect(transfer.previewImport({ botId: "voxloom", mode: "url", cardUrl: "https://10.0.0.8/a2a/agents/x", allowPrivate: false, requiresKey: false })).rejects.toThrow("private or LAN")
    clipboardText = connJson
    const fromClip = await transfer.previewImport({ botId: "voxloom", mode: "clipboard" })
    if (fromClip.status !== "preview") throw new Error("expected preview")
    transfer.cancelImport(fromClip.preview.handle)
    expect(transfer.importHandles).toBe(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function a2aChange(over: Partial<ChangeInfo> = {}): ChangeInfo {
  const now = Date.now()
  return {
    changeId: "chg-a2a",
    tool: "import_a2a_agent",
    origin: "app",
    tier: "confirm",
    state: "pending",
    summary: "Import A2A Agent",
    items: [{ key: "agent", field: "agent", label: "Agent", action: "add", before: "", after: "Peer" }],
    fields: [],
    digest: "dig-a2a",
    undoable: false,
    createdAt: now,
    expiresAt: now + 600_000,
    outcome: null,
    undoneAt: null,
    ...over,
  } as ChangeInfo
}

test("first-class A2A import keeps .a2a.json keys in main, opens SecureInput for manual keyed URLs, and handles refresh/remove", async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "fb-a2a-fc-"))
  const key = `vlu_${"K".repeat(43)}`
  const pin = "ef".repeat(32)
  let clipboardText = JSON.stringify({
    format: "flybots.a2a.v1",
    name: "Remote Peer",
    agentUrl: "https://peer.example.com:47822/a2a/agents/peer",
    key,
    pin,
  })

  const fake = new FakeBackend()
  fake.metaValue = {
    ...fake.metaValue,
    capabilities: { ...fake.metaValue.capabilities, a2aImport: true, a2aInvites: true, changes: true, changeFields: true },
  }
  const backend = fake as unknown as AgentBackend
  let agentsList: AgentInfo[] = [
    {
      ref: "o/local", ownerAccountId: "o", agentId: "local", revision: 1, name: "Local", access: "off",
      serviceProfile: "local", kind: "local", enabled: true, callable: { submitTask: true, getTask: true, update: true },
      skills: ["local-skill"], mcpServers: ["local-mcp"], workspaceCount: 1,
    },
  ]
  const createdChanges: Array<{ tool: string; args: Record<string, unknown> }> = []
  const decidedChanges: Array<{ changeId: string; decision: string; fields?: Record<string, string> }> = []
  const previewCalls: Array<{ cardUrl: string; token?: string; certPin?: string; allowPrivate?: boolean }> = []
  const pendingChanges = new Map<string, ChangeInfo>()

  backend.agents = async () => agentsList
  backend.previewA2a = async (input) => {
    previewCalls.push(input)
    if (input.cardUrl === "https://secured.example.com/a2a/agents/s" && input.token === undefined) {
      throw new AgentApiError("unauthorized", "Bearer token required", 401)
    }
    return {
      name: "Remote Peer",
      description: "Helps with research",
      host: new URL(input.cardUrl).host,
      cardUrl: input.cardUrl,
      skills: [{ id: "search", name: "Web Search", description: "Searches the web" }],
      streaming: true,
      auth: input.token !== undefined || input.cardUrl.includes("secured") ? "bearer" : "none",
      keyVerified: input.token !== undefined,
      isPrivateAddress: false,
      pinned: input.certPin !== undefined,
    }
  }
  backend.createChange = async ({ tool, args }) => {
    const a = (args ?? {}) as Record<string, unknown>
    createdChanges.push({ tool, args: a })
    if (tool === "import_a2a_agent_with_key") {
      const chg = a2aChange({
        changeId: `chg-imp-${createdChanges.length}`,
        tool,
        items: [{ key: "agent", field: "agent", label: "Agent", action: "add", before: "", after: String(a.name ?? "") }],
        fields: [{ name: "bearerToken", label: "Bearer token", secret: true }],
      })
      pendingChanges.set(chg.changeId, chg)
      return { change: chg }
    }
    if (tool === "import_a2a_agent") {
      const chg = a2aChange({ changeId: `chg-imp-${createdChanges.length}`, tool })
      pendingChanges.set(chg.changeId, chg)
      return { change: chg }
    }
    if (tool === "refresh_a2a_agent") {
      const chg = a2aChange({ changeId: "chg-ref", tool, items: [{ key: "skills", field: "skills", label: "Skills", action: "change", before: "", after: "Updated" }] })
      pendingChanges.set(chg.changeId, chg)
      return { change: chg }
    }
    const chg = a2aChange({ changeId: `chg-${tool}`, tool, items: [{ key: "agent", field: "agent", label: "Agent", action: "change", before: "", after: String(a.ref ?? "") }] })
    pendingChanges.set(chg.changeId, chg)
    return { change: chg }
  }
  backend.getChange = async (id) => pendingChanges.get(id) ?? a2aChange({ changeId: id, state: "applied" })
  backend.decideChange = async (changeId, body) => {
    decidedChanges.push({ changeId, decision: body.decision, ...(body.fields === undefined ? {} : { fields: body.fields }) })
    const existing = pendingChanges.get(changeId) ?? a2aChange({ changeId })
    if (existing.tool === "import_a2a_agent_with_key" || existing.tool === "import_a2a_agent") {
      const idx = agentsList.filter((x) => x.kind === "a2a").length + 1
      const ref = `o/remote-${idx}`
      const a2aRow: AgentInfo = {
        ref, ownerAccountId: "o", agentId: `remote-${idx}`, revision: 1, name: `Imported ${idx}`,
        access: "off", serviceProfile: "a2a", kind: "a2a", enabled: true,
        callable: { submitTask: true, getTask: true, update: true },
        skills: ["should-be-hidden-for-a2a"], mcpServers: ["hidden-mcp"], workspaceCount: 9,
        a2aSummary: {
          host: "peer.example.com:47822", auth: existing.tool === "import_a2a_agent_with_key" ? "bearer" : "none",
          pinned: existing.tool === "import_a2a_agent_with_key", allowPrivate: false,
          skills: [{ id: "search", name: "Web Search", description: "Searches the web" }],
        },
      }
      agentsList = [...agentsList, a2aRow]
      const applied = { ...existing, state: "applied" as const, agent: { ownerAccountId: "o", agentId: `remote-${idx}` } }
      pendingChanges.set(changeId, applied)
      return applied
    }
    if (existing.tool === "refresh_a2a_agent") {
      agentsList = agentsList.map((a) => a.ref === "o/remote-1"
        ? { ...a, revision: 2, a2aSummary: { ...a.a2aSummary!, skills: [{ id: "new", name: "Refreshed Skill", description: "Fresh" }] } }
        : a)
      return { ...existing, state: "applied" as const }
    }
    if (existing.tool === "update_agent") {
      agentsList = agentsList.map((a) => a.ref === "o/remote-1" ? { ...a, enabled: false, revision: 3 } : a)
      return { ...existing, state: "applied" as const }
    }
    if (existing.tool === "delete_agent") {
      agentsList = agentsList.filter((a) => a.ref !== "o/remote-1")
      return { ...existing, state: "applied" as const }
    }
    return { ...existing, state: "applied" as const }
  }

  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  const store = new SettingsStore(memorySettingsIo())
  const botKeys = new BotKeyStore(join(dir, "bot-keys.json"), fakeSafeStorage())
  const runs = new Runs(registry)
  const bots = new BotsService({ store, keys: botKeys, registry, runs, bot: { keys: botKeys } })
  const settings = new SettingsService({ store, keys: botKeys, desktop: noDesktop })
  const bundles = new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } })
  const sec = secureDeps(registry)
  const a2aTransfer = new A2aTransferService({
    registry,
    sidecar: { view: { state: "running" }, hasChild: true, origin: "http://127.0.0.1:4000", dataDir: undefined } as never,
    keys: { current: () => ({ account: { accountId: "o" } }) } as never,
    bots,
    clipboard: { readText: async () => clipboardText },
    secure: sec.secure,
    store,
    lookup: async () => ["192.168.1.20"],
    newHandle: (() => { let n = 0; return () => `h${++n}` })(),
  })
  const handlers = createHandlers({
    ...sec, sidecar: { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: undefined, retry: async () => undefined } as never,
    keys: { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never,
    registry, runs, bots, bundles, settings, a2aTransfer, store, clipboard: { readText: async () => clipboardText },
    appVersion: "0.0.0", openExternal: () => undefined,
  })
  const call = (ch: keyof typeof handlers, payload?: unknown) => handlers[ch](payload, { sink: { send: () => true }, surface: "main" })

  try {
    // 1) Clipboard import with key stays entirely inside main (no SecureInput opened).
    const clipPrev = await a2aTransfer.previewImport({ botId: "voxloom", mode: "clipboard" })
    expect(clipPrev.status).toBe("preview")
    expect(JSON.stringify(clipPrev)).not.toContain(key)
    expect(JSON.stringify(clipPrev)).not.toContain(pin)
    if (clipPrev.status !== "preview") throw new Error("expected preview")
    expect(clipPrev.preview).toMatchObject({ backendMode: "first_class", auth: "bearer", keyVerified: true, hasKey: true, requiresSecureKey: false, pinned: true })
    expect(previewCalls[0]).toEqual({ cardUrl: "https://peer.example.com:47822/a2a/agents/peer", token: key, certPin: pin, allowPrivate: false })

    const clipDone = await a2aTransfer.confirmImport({ handle: clipPrev.preview.handle, name: "Peer On Engine", allowPrivate: false })
    expect(clipDone).toEqual({ status: "imported_agent", agentRef: "o/remote-1", name: "Imported 1" })
    expect(sec.shell.shown).toBe(0)
    expect(createdChanges[0]).toMatchObject({ tool: "import_a2a_agent_with_key", args: { name: "Peer On Engine", certPin: pin } })
    expect(decidedChanges[0]).toEqual({ changeId: "chg-imp-1", decision: "approve", fields: { bearerToken: key } })

    // 2) Manual URL requiring key falls back from 401 preview to SecureInput on confirm.
    const urlPrev = await a2aTransfer.previewImport({ botId: "voxloom", mode: "url", cardUrl: "https://secured.example.com/a2a/agents/s", allowPrivate: false, requiresKey: true })
    if (urlPrev.status !== "preview") throw new Error("expected preview")
    expect(urlPrev.preview).toMatchObject({ backendMode: "first_class", requiresSecureKey: true, auth: "bearer", hasKey: false })
    const awaiting = await a2aTransfer.confirmImport({ handle: urlPrev.preview.handle, name: "Secured Remote", allowPrivate: false })
    expect(awaiting).toEqual({ status: "awaiting_key", changeId: "chg-imp-2" })
    expect(sec.shell.shown).toBe(1)
    const req = (await handlers[ipc.CHANNELS.secureRequest](undefined, { sink: { send: () => true }, surface: "secure" })) as { ok: true; value: { requestId: string } }
    await handlers[ipc.CHANNELS.secureSubmit]({ requestId: req.value.requestId, values: { bearerToken: "vlu_secure_typed" } }, { sink: { send: () => true }, surface: "secure" })
    expect(decidedChanges[1]).toEqual({ changeId: "chg-imp-2", decision: "approve", fields: { bearerToken: "vlu_secure_typed" } })

    // 3) Keyless manual URL runs import_a2a_agent directly without SecureInput.
    const freePrev = await a2aTransfer.previewImport({ botId: "voxloom", mode: "url", cardUrl: "https://open.example.com/a2a/agents/open", allowPrivate: false, requiresKey: false })
    if (freePrev.status !== "preview") throw new Error("expected preview")
    const freeDone = await a2aTransfer.confirmImport({ handle: freePrev.preview.handle, name: "Open Remote", allowPrivate: false })
    expect(freeDone).toEqual({ status: "imported_agent", agentRef: "o/remote-3", name: "Imported 3" })
    expect(createdChanges[2]?.tool).toBe("import_a2a_agent")

    // 4) toAgentView sanitizes A2A agents and hides local skills/mcpServers/workspaceCount.
    const a2aView = toAgentView(agentsList.find((a) => a.ref === "o/remote-1")!, "o")
    expect(a2aView).toMatchObject({ kind: "a2a", revision: 1, a2aSummary: { host: "peer.example.com:47822", auth: "bearer", pinned: true } })
    expect(a2aView.skills).toBeUndefined()
    expect(a2aView.mcpServers).toBeUndefined()
    expect(a2aView.workspaceCount).toBeUndefined()

    // 5) IPC refresh and remove: remove disables enabled A2A agent first, then deletes it.
    const refreshed = await call(ipc.CHANNELS.a2aRefreshAgent, { botId: "voxloom", ref: "o/remote-1" })
    expect(refreshed).toMatchObject({ ok: true, value: { ref: "o/remote-1", revision: 2, a2aSummary: { skills: [{ id: "new", name: "Refreshed Skill" }] } } })
    const removed = await call(ipc.CHANNELS.a2aRemoveAgent, { botId: "voxloom", ref: "o/remote-1" })
    expect(removed).toEqual({ ok: true, value: null })
    expect(createdChanges.slice(-2)).toEqual([
      { tool: "update_agent", args: { ref: "o/remote-1", expectedRevision: 2, enabled: false } },
      { tool: "delete_agent", args: { ref: "o/remote-1", expectedRevision: 3 } },
    ])
    expect(agentsList.some((a) => a.ref === "o/remote-1")).toBe(false)

    // Only the trusted engine sees the stable address. The UI confirms the peer, never the stale IP.
    clipboardText = JSON.stringify({ format: "flybots.a2a.v1", name: "Moving Peer",
      agentUrl: "https://192.168.1.17:47822/a2a/agents/peer", key, pin })
    const lan = await a2aTransfer.previewImport({ botId: "voxloom", mode: "clipboard" })
    if (lan.status !== "preview") throw new Error("expected preview")
    expect(lan.preview).toMatchObject({ roaming: true, isPrivateAddress: true, backendMode: "first_class", keyVerified: true })
    expect(JSON.stringify(lan)).not.toMatch(/192\.168|\.local|vlu_|https:/u)
    const stable = previewCalls.at(-1)!.cardUrl
    expect(stable).toMatch(/^https:\/\/fb-[a-f0-9]{24}\.local:47822\/a2a\/agents\/peer$/u)
    await expect(a2aTransfer.confirmImport({ handle: lan.preview.handle, name: "LAN", allowPrivate: false })).rejects.toThrow("confirmation")
    await a2aTransfer.confirmImport({ handle: lan.preview.handle, name: "LAN", allowPrivate: true })
    expect(createdChanges.at(-1)?.args).toMatchObject({ cardUrl: stable, allowPrivate: true, certPin: pin })
  } finally {
    a2aTransfer.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("A2A invite listing/revocation, legacy bot migration (with partial failures), and LocalVoxloomBot S3 capabilities", async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "fb-a2a-inv-"))
  const fake = new FakeBackend()
  fake.metaValue = {
    ...fake.metaValue,
    capabilities: { ...fake.metaValue.capabilities, a2aImport: true, a2aInvites: true, changes: true, changeFields: true },
  }
  const backend = fake as unknown as AgentBackend
  let invites: A2aInviteInfo[] = [
    { tokenId: "tok-1", agentRef: "o/local", agentName: "Helper", audience: "https://lan:47822", createdAt: 1000, expiresAt: 9_999_999_999_999, lastUsedAt: 2000, revokedAt: null },
  ]
  const revoked: string[] = []
  let importedCount = 0
  backend.listA2aInvites = async () => invites
  backend.revokeA2aInvite = async (tokenId) => {
    revoked.push(tokenId)
    invites = invites.map((i) => i.tokenId === tokenId ? { ...i, revokedAt: 3000 } : i)
    return { tokenId, revoked: true }
  }
  backend.previewA2a = async (input) => {
    if (input.cardUrl.includes("offline")) throw new AgentApiError("unavailable", "Connection refused", 0)
    return {
      name: "Good Peer", description: "Online peer", host: "good.example.com", cardUrl: input.cardUrl,
      skills: [{ id: "s1", name: "Analyze", description: "Analyzes data" }], streaming: true,
      auth: input.token !== undefined ? "bearer" : "none", keyVerified: input.token !== undefined, isPrivateAddress: false, pinned: false,
    }
  }
  backend.agents = async () => importedCount === 0
    ? []
    : [{ ref: "o/migrated-1", ownerAccountId: "o", agentId: "migrated-1", revision: 1, name: "Good Peer", access: "off", serviceProfile: "a2a", kind: "a2a", enabled: true, callable: { submitTask: true, getTask: true, update: true } }]
  backend.createChange = async ({ tool }) => ({
    change: a2aChange({ changeId: "chg-mig", tool, fields: [{ name: "bearerToken", label: "Bearer", secret: true }] }),
  })
  backend.decideChange = async (_id, body) => {
    expect(body.fields).toEqual({ bearerToken: "vlu_legacy_secret" })
    importedCount += 1
    return a2aChange({ changeId: "chg-mig", tool: "import_a2a_agent_with_key", state: "applied", agent: { ownerAccountId: "o", agentId: "migrated-1" } })
  }

  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  const store = new SettingsStore(memorySettingsIo())
  const botKeys = new BotKeyStore(join(dir, "bot-keys.json"), fakeSafeStorage())
  const runs = new Runs(registry)
  const bots = new BotsService({ store, keys: botKeys, registry, runs, bot: { keys: botKeys } })
  const goodBot = bots.add({ name: "Good Peer", agentUrl: "https://good.example.com/a2a/agents/g", key: "vlu_legacy_secret" })
  const badBot = bots.add({ name: "Offline Peer", agentUrl: "https://offline.example.com/a2a/agents/b", key: "vlu_offline_secret" })

  const transfer = new A2aTransferService({
    registry,
    sidecar: { view: { state: "running" }, hasChild: true, origin: "http://127.0.0.1:4000", dataDir: undefined } as never,
    keys: { current: () => ({ account: { accountId: "o" } }) } as never,
    bots,
    clipboard: { readText: async () => "" },
    store,
  })

  try {
    const localBot = new LocalVoxloomBot({
      sidecar: { origin: "http://127.0.0.1:4000", view: { state: "running" }, onChange: () => () => undefined } as never,
      keys: new KeyHolder({ binary: () => null }),
    })
    ;(localBot as unknown as { backend(): Promise<AgentBackend> }).backend = async () => backend
    expect((await localBot.describe()).capabilities).toMatchObject({ a2aImport: true, a2aInvites: true })

    expect(await transfer.listInvites("voxloom")).toMatchObject({
      status: "ok",
      invites: [{ tokenId: "tok-1", agentName: "Helper", revokedAt: null }],
    })
    await transfer.revokeInvite("voxloom", "tok-1")
    expect(revoked).toEqual(["tok-1"])
    expect(await transfer.listInvites("voxloom")).toMatchObject({
      status: "ok",
      invites: [{ tokenId: "tok-1", revokedAt: 3000 }],
    })

    const migrated = await transfer.migrateLegacyBots("voxloom")
    expect(migrated).toEqual({
      migrated: 1,
      failed: [{ botId: badBot.id, name: "Offline Peer", reason: "Connection refused" }],
    })
    expect(store.read().bots.map((b) => b.id)).toEqual([badBot.id])
    expect(botKeys.get(goodBot.id)).toBeUndefined()
    expect(botKeys.get(badBot.id)).toBe("vlu_offline_secret")
  } finally {
    transfer.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the bound A2A share port is remembered so an exported connection survives restarts", () => {
  // No stored sharing section: the effective default (packaged: on) is recorded with the bound port,
  // and unknown fields are preserved.
  const io = memorySettingsIo(JSON.stringify({ theme: "nord", futureField: { keep: true } }))
  const store = new SettingsStore(io)
  rememberA2aPort(store, 53113, true)
  const saved = store.read()
  expect(saved.a2aSharing).toEqual({ enabled: true, port: 53113 })
  expect(JSON.parse(io.read()!).futureField).toEqual({ keep: true })
  expect(JSON.parse(io.read()!).theme).toBe("nord")

  // A stored host and enabled intent are preserved when the fallback port changes again.
  const io2 = memorySettingsIo(JSON.stringify({ a2aSharing: { enabled: true, host: "192.168.1.5", port: 53113 } }))
  const store2 = new SettingsStore(io2)
  rememberA2aPort(store2, 54000, true)
  expect(store2.read().a2aSharing).toEqual({ enabled: true, host: "192.168.1.5", port: 54000 })

  // The same port is not rewritten (a restart that keeps the port does not touch the profile).
  let writes = 0
  const counting = { read: () => io2.read(), write: (text: string) => { writes += 1; io2.write(text) } }
  rememberA2aPort(new SettingsStore(counting), 54000, true)
  expect(writes).toBe(0)

  // A stored enabled:false is never flipped by remembering a port.
  const io3 = memorySettingsIo(JSON.stringify({ a2aSharing: { enabled: false, port: 47822 } }))
  const store3 = new SettingsStore(io3)
  rememberA2aPort(store3, 54001, true)
  expect(store3.read().a2aSharing).toEqual({ enabled: false, port: 54001 })
})
