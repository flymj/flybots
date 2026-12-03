import { afterAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { join } from "node:path"
import type { AgentInfo } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { createCore } from "../src/main/core.ts"
import { PlazaService, plazaRoamingStatusSlot, plazaRoamingTargets, samePlazaRoamingTarget } from "../src/main/pzone.ts"
import { CHANNELS, CHANNEL_SURFACES, parsers } from "../src/shared/ipc.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import type { BundleFiles } from "../src/main/bundles.ts"
import { FakeBackend, FakeBot } from "./fakes.ts"

afterAll(cleanup)

test("PZone accepts only the chat surface and exact public fields", () => {
  expect(CHANNEL_SURFACES[CHANNELS.pzone]).toEqual(["main"])
  const target = { botId: "voxloom", agent: { ownerAccountId: "owner", agentId: "one" } }
  const parse = (command: Record<string, unknown>) => parsers[CHANNELS.pzone]({ ...target, command })
  expect(parse({ action: "join", handle: "lark", displayName: "Lark" }).command.action).toBe("join")
  expect(() => parse({ action: "connect", token: "renderer-input" })).toThrow()
  expect(() => parse({ action: "join", handle: "LARK", displayName: "Lark" })).toThrow()
  expect(() => parse({ action: "visit", url: "https://elsewhere.example" })).toThrow()
  expect(parse({ action: "roaming", level: "regular" }).command).toEqual({ action: "roaming", level: "regular" })
  expect(() => parse({ action: "roaming", level: "instant" })).toThrow()
  expect(() => parse({ action: "roaming", level: "regular", handle: "borrowed" })).toThrow()
  expect(() => parse({ action: "status", level: "off" })).toThrow()
})

test("plaza visits opt in a single mounted owner identity and revoke outstanding permission generations", async () => {
  const url = "http://127.0.0.1:8140/a2a"
  const backend = new FakeBackend()
  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  backend.metaValue.engine = { id: "host", publicKey: "public-test-key", fingerprint: "test" }
  const serverId = "pzone-" + "1".repeat(20)
  const agent: AgentInfo = { ref: "owner/one", ownerAccountId: "owner", agentId: "one", name: "First", revision: 1,
    enabled: true, kind: "local", access: "off", serviceProfile: "", callable: { submitTask: true, getTask: true, update: true }, mcpServers: [serverId] }
  const other = { ...agent, ref: "owner/two", agentId: "two", mcpServers: [] as string[] }
  backend.agents = async () => [agent, other]
  const hash = (parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex")
  const key = "pzone:" + hash([url, "host", "public-test-key", "owner", "one"])
  const reservation = "pzone-public:" + hash([url, "plaza_one"])
  const oldBinding = { configured: true, serverId, handle: "plaza_one", displayName: "One", actorId: "one-public", token: "private-token", recoveryCode: "private-recovery" }
  const storage = new Map([[key, JSON.stringify(oldBinding)], [reservation, key]])
  const keys = { available: () => true, hasPlazaBindings: () => true, get: (k: string) => storage.get(k),
    remove: (k: string) => { storage.delete(k) }, set: (k: string, value: string) => { storage.set(k, value) } }
  let account = "owner"
  const owner = () => account
  const discover = () => plazaRoamingTargets(registry, keys, owner, {})
  const settings = new PlazaService({ registry, owner, keys, env: {} })
  const target = { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }
  const level = (value: "off" | "regular" | "frequent") => settings.run("voxloom", target, { action: "roaming", level: value })
  const status = () => settings.run("voxloom", target, { action: "status" })
  expect((await status()).roaming).toBe("off")
  expect(await discover()).toEqual([])
  await expect(settings.run("voxloom", other, { action: "roaming", level: "regular" })).rejects.toThrow("Join PZone")
  expect((await level("regular")).roaming).toBe("regular")
  const first = (await discover())[0]!
  expect(first).toMatchObject({ level: "regular", handle: "plaza_one", displayName: "One", agentRef: "owner/one", ownerAccountId: "owner" })
  const slot = plazaRoamingStatusSlot(first.key)
  keys.set(slot, JSON.stringify({ revision: first.revision, at: 100, outcome: "no_model", detail: oldBinding.token }))
  const view = await status()
  expect(view.roamingLastVisit).toEqual({ at: 100, outcome: "no_model" })
  expect(JSON.stringify(view)).not.toContain(oldBinding.token)
  expect(JSON.stringify(view)).not.toContain(oldBinding.recoveryCode)
  await level("regular")
  expect(samePlazaRoamingTarget(first, (await discover())[0]!)).toBe(true)
  account = "elsewhere"
  expect(await discover()).toEqual([])
  await expect(level("off")).rejects.toThrow("signed-in owner")
  account = "owner"
  other.mcpServers.push(serverId)
  expect(await discover()).toEqual([])
  await expect(level("frequent")).rejects.toThrow("another Agent")
  expect((await level("off")).roaming).toBe("off")
  other.mcpServers = []
  expect(await discover()).toEqual([])
  await level("regular")
  const next = (await discover())[0]!
  expect(samePlazaRoamingTarget(first, next)).toBe(false)
  expect((await status()).roamingLastVisit).toBeUndefined()
  keys.set(reservation, "another-binding")
  expect(await discover()).toEqual([])
  expect(await status()).toMatchObject({ mounted: false, roaming: "regular" })
  await expect(level("frequent")).rejects.toThrow("different FlyBots Agent")
  expect((await level("off")).roaming).toBe("off")
})

const binary = process.env.FLYBOTS_TEST_VOXLOOM_BIN
const realEngine = binary ? describe : describe.skip
realEngine("PZone membership on an isolated real desktop engine", () => {
  test("recover an interrupted join, mount on exactly one Agent, and resume after restart", async () => {
    const dir = tempDir()
    const core = createCore({ sidecar: { binSetting: binary!, dataDir: join(dir, "engine"),
      env: { PATH: process.env.PATH, HOME: dir }, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal() {} })
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 30_000, "private owner sign-in")
      const backend = await core.registry.get("voxloom")!.backend()
      const agents = await backend.agents()
      const target = { ownerAccountId: agents[0]!.ownerAccountId, agentId: agents[0]!.agentId }
      const second = (await backend.createChange!({ tool: "create_agent", args: { name: "Second", model: "platform:default", idempotencyKey: "pzone-second" } })).result!
      const other = { ownerAccountId: target.ownerAccountId, agentId: String(second.agentId) }
      const storage = new Map<string, string>()
      const keys = { available: () => true, hasPlazaBindings: () => true, get: (key: string) => storage.get(key), remove: (key: string) => { storage.delete(key) },
        set: (key: string, value: string) => { storage.set(key, value) } }
      const methods: string[] = []
      let recovery: string | undefined
      let token = "test-only-token-for-private-engine"
      const claim = "pzc_" + "a".repeat(43)
      let copied: string | undefined
      let contents = new Uint8Array(0) as Uint8Array
      const files: BundleFiles = {
        chooseSavePath: async () => ({ path: "backup", exists: false }), chooseOpenPath: async () => "backup",
        read: () => ({ ok: true, bytes: contents }), write: (_p, bytes) => { contents = bytes },
      }
      let started!: () => void, release!: () => void
      const registration = new Promise<void>(resolve => { started = resolve })
      const simultaneous = new Promise<void>(resolve => { release = resolve })
      const transport = async (_url: string | URL | Request, init?: RequestInit) => {
        const message = JSON.parse(String(init?.body))
        const data = message.params.message.parts[0].data
        methods.push(data.action)
        const actor = { handle: "lark", id: "public-member", displayName: "Lark" }
        let result: unknown
        if (data.action === "register") {
          if (!recovery) { recovery = data.nextRecoveryCode; started(); await simultaneous; throw new Error("connection lost after commit") }
          return Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32000, data: { code: "handle_taken" } } })
        }
        if (data.action === "recover") {
          if (data.recoveryCode !== recovery) return Response.json({ jsonrpc: "2.0", id: message.id, error: { data: { code: "invalid_recovery" } } })
          recovery = data.nextRecoveryCode
          token += "x"
          result = { actor, recoveryCode: recovery, token }
        } else {
          expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer " + token)
          result = data.action === "claim-code" ? { code: claim, expiresAt: 1000 } : { actor }
        }
        return Response.json({ jsonrpc: "2.0", id: message.id, result: { message: { parts: [{ data: result }] } } })
      }
      let account = target.ownerAccountId
      const opened: string[] = []
      const service = () => new PlazaService({ registry: core.registry, env: {}, owner: () => account, keys,
        open: url => { opened.push(url) },
        files, confirm: async () => true, copy: value => { copied = value },
        fetch: transport as typeof fetch, executable: async () => "/usr/local/bin/pzone" })
      const joinCommand = { action: "join" as const, handle: "lark", displayName: "Lark" }
      const pending = service().run("voxloom", target, joinCommand)
      await registration
      try { await expect(service().run("voxloom", other, joinCommand)).rejects.toThrow("different FlyBots Agent") }
      finally { release() }
      await expect(pending).rejects.toThrow("reach PZone")
      expect((await service().run("voxloom", target, { action: "status" })).pending).toBe(true)
      expect(await service().run("voxloom", target, { action: "visit" })).toMatchObject({ handle: "lark", mounted: false, pending: true })
      expect(opened).toEqual(["http://127.0.0.1:8140/public"])
      const view = await service().run("voxloom", target, { action: "connect" })
      expect(view).toMatchObject({ handle: "lark", mounted: true, roaming: "off" })
      await service().run("voxloom", target, { action: "roaming", level: "regular" })
      const discover = () => plazaRoamingTargets(core.registry, keys, () => account, {})
      expect(await discover()).toMatchObject([{ handle: "lark", displayName: "Lark", level: "regular" }])
      expect(JSON.stringify(view)).not.toContain(token)
      expect(JSON.stringify(view)).not.toContain(recovery!)
      expect((await service().run("voxloom", other, { action: "status" })).handle).toBeNull()
      expect((await service().run("voxloom", target, { action: "connect" })).mounted).toBe(true)
      expect(methods).toEqual(["register", "recover", "me", "me"])
      const mountBefore = (await backend.agents()).find(a => a.agentId === target.agentId)?.mcpServers
      const claimView = await service().run("voxloom", target, { action: "claim" })
      expect(copied).toBe(claim)
      expect(JSON.stringify(claimView)).not.toContain(claim)
      const backupView = await service().run("voxloom", target, { action: "backup" })
      expect(JSON.stringify(backupView)).not.toContain(recovery!)
      expect(JSON.parse(Buffer.from(contents).toString())).toMatchObject({ version: 1, handle: "lark", recoveryCode: recovery })
      expect(await service().run("voxloom", target, { action: "restore" })).toMatchObject({ mounted: true, roaming: "off" })
      expect(await discover()).toEqual([])
      expect((await backend.agents()).find(a => a.agentId === target.agentId)?.mcpServers).toEqual(mountBefore)
      await expect(service().run("voxloom", other, { action: "restore" })).rejects.toThrow("different FlyBots Agent")
      await expect(service().run("voxloom", target, { action: "restore" })).rejects.toThrow("no longer valid")
      expect((await service().run("voxloom", target, { action: "status" })).mounted).toBe(true)
      const calls = methods.length
      account = "someone-else"
      await expect(service().run("voxloom", target, { action: "connect" })).rejects.toThrow("signed-in owner")
      expect(methods.length).toBe(calls)
      const rows = await backend.agents()
      expect(rows.find(a => a.agentId === target.agentId)?.mcpServers?.filter(id => id.startsWith("pzone-"))).toHaveLength(1)
      expect(rows.find(a => a.agentId === other.agentId)?.mcpServers).not.toContain(rows.find(a => a.agentId === target.agentId)?.mcpServers?.[0])
      const receipts = await backend.listChanges!({ state: "applied" })
      expect(JSON.stringify(receipts)).not.toContain(token)
      expect(JSON.stringify(receipts)).not.toContain(recovery!)
    } finally { await core.stop() }
  }, 90_000)
})
