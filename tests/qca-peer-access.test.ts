import { expect, test } from "bun:test"
import { BackendRegistry } from "../src/main/backends.ts"
import { ServersService } from "../src/main/servers.ts"
import { Runs } from "../src/main/runs.ts"
import { QcaPeerAccess } from "../src/main/qca-peer-access.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { CHANNELS, CHANNEL_SURFACES, parsers } from "../src/shared/ipc.ts"

const server = { id: "srv-one", name: "Build host", host: "build" }
const bot = { id: "cloud", name: "Reviewer", managedQca: true,
  agentUrl: "https://api.qoder.com/api/v1/forward/templates/tmpl_one/a2a/agent-card.json?identity_id=idn_one" }

function fixture(confirm = async () => true) {
  const store = new SettingsStore(memorySettingsIo(JSON.stringify({ bots: [bot], servers: [server], collabGrantAt: 10 })))
  let identity = { engineId: "engine-a", ownerAccountId: "owner-a" }
  let registrationsReady = false
  const peers = { inspect: async () => ({ ...identity }), sync: () => {}, registrationStatus: () => ({ ready: registrationsReady }) }
  const access = new QcaPeerAccess(store, peers, confirm)
  return { access, store, changeOwner: () => { identity = { engineId: "engine-a", ownerAccountId: "owner-b" } }, ready: () => { registrationsReady = true } }
}

test("server pairing and Qoder host authorization only accept their typed local-chat inputs", () => {
  for (const channel of [CHANNELS.peersList, CHANNELS.peersSetPair, CHANNELS.peersSetQcaHost]) expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
  expect(() => parsers[CHANNELS.peersSetPair]({ firstBotId: "A", secondBotId: "A", enabled: true })).toThrow()
  expect(() => parsers[CHANNELS.peersSetPair]({ firstBotId: "A", secondBotId: "B", enabled: false, host: "elsewhere" })).toThrow()
  expect(() => parsers[CHANNELS.peersSetQcaHost]({ botId: "A", serverId: "B", confirmed: true })).toThrow()
  expect(parsers[CHANNELS.peersSetQcaHost]({ botId: "A", serverId: null })).toEqual({ botId: "A", serverId: null })
})

test("declining the remote route preserves the desktop scope, even with the prior local standing grant", async () => {
  let prompts = 0
  const f = fixture(async () => { prompts++; return false })
  await expect(f.access.select(bot.id, server.id)).rejects.toThrow("cancelled")
  expect(prompts).toBe(1)
  expect(f.store.read().qcaPeerGrants).toBeUndefined()
})

test("approved route displays registration state and returning to desktop revokes and starts a fresh epoch", async () => {
  const f = fixture()
  await f.access.select(bot.id, server.id)
  const grant = f.store.read().qcaPeerGrants?.[0]
  expect(grant).toMatchObject({ botId: bot.id, serverId: server.id, ownerAccountId: "owner-a", engineId: "engine-a" })
  expect(f.access.list()).toEqual([{ botId: bot.id, label: bot.name, serverId: server.id, ready: false }])
  f.ready()
  expect(f.access.list()[0]?.ready).toBe(true)
  const before = f.store.read().bots[0]?.qcaLocalEpoch
  await f.access.select(bot.id, null)
  expect(f.store.read().qcaPeerGrants).toBeUndefined()
  expect(f.store.read().bots[0]?.qcaLocalEpoch).not.toBe(before)
})

test("a new remote account or removed server cannot inherit a pending native confirmation", async () => {
  for (const action of ["change owner", "remove server", "restore desktop"]) {
    const pending = Promise.withResolvers<boolean>()
    const entered = Promise.withResolvers<void>()
    const f = fixture(async () => { entered.resolve(); return pending.promise })
    const selecting = f.access.select(bot.id, server.id)
    await entered.promise
    if (action === "change owner") f.changeOwner()
    if (action === "remove server") f.access.removingServer(server.id)
    if (action === "restore desktop") await f.access.select(bot.id, null)
    pending.resolve(true)
    await expect(selecting).rejects.toThrow("changed")
    expect(f.store.read().qcaPeerGrants).toBeUndefined()
  }
})

for (const failure of ["before cleanup", "forgetting the server"] as const) {
  test(`removing an SSH server recovers from a settings failure ${failure} without moving its Qoder conversation`, async () => {
    const io = memorySettingsIo(JSON.stringify({ bots: [bot], servers: [server] }))
    let refuse = false
    const store = new SettingsStore({
      read: io.read,
      write(text) {
        const saved = JSON.parse(text) as { servers: { id: string }[] }
        if (refuse && (failure === "before cleanup" || !saved.servers.some(row => row.id === server.id))) {
          throw new Error("Disk full while saving settings.")
        }
        io.write(text)
      },
    })
    const registry = new BackendRegistry([])
    let servers: ServersService
    const access = new QcaPeerAccess(store, {
      inspect: async id => {
        if (servers.isRemoving(id)) throw new Error("Server is being removed.")
        return { engineId: "engine-a", ownerAccountId: "owner-a" }
      },
      sync() {}, registrationStatus: () => ({ ready: true }),
    }, async () => true)
    const cleanupStates: boolean[] = []
    const cleanupAuthorizations: string[] = []
    servers = new ServersService({
      registry, store, runs: new Runs(registry), sidecar: { env: {} }, desktop: { confirmServer: async () => true },
      onChange() {}, onRemovingPeerHost: id => access.removingServer(id),
      groupLinks: {
        async removing(id) {
          cleanupStates.push(servers.isRemoving(id) && servers.engine(id) !== undefined && registry.has(id))
          cleanupAuthorizations.push(await access.select(bot.id, id).then(() => "granted", error => error.message))
        },
        removed() {},
      },
    })
    await access.select(bot.id, server.id)
    const before = store.read()
    const engine = servers.engine(server.id)
    refuse = true
    await expect(servers.remove(server.id)).rejects.toThrow("Disk full")
    expect(servers.isRemoving(server.id)).toBe(false)
    expect(servers.engine(server.id)).toBe(engine)
    expect(registry.has(server.id)).toBe(true)
    expect(store.read().servers).toEqual(before.servers)
    expect(store.read().qcaPeerGrants).toEqual(before.qcaPeerGrants)
    expect(store.read().bots[0]?.qcaLocalEpoch).toBe(before.bots[0]?.qcaLocalEpoch)

    refuse = false
    await access.select(bot.id, null)
    await access.select(bot.id, server.id)
    const epoch = store.read().bots[0]?.qcaLocalEpoch
    await servers.remove(server.id)
    expect(servers.has(server.id)).toBe(false)
    expect(registry.has(server.id)).toBe(false)
    expect(store.read().servers).toEqual([])
    expect(store.read().qcaPeerGrants).toBeUndefined()
    expect(store.read().bots[0]?.qcaLocalEpoch).not.toBe(epoch)
    expect(cleanupStates).toEqual(failure === "before cleanup" ? [true] : [true, true])
    expect(cleanupAuthorizations).toEqual(cleanupStates.map(() => "Server is being removed."))
  })
}

test("duplicate Qoder names identify the specific template and runtime identity in Network and native confirmation", async () => {
  let prompt = ""
  const f = fixture()
  const store = f.store
  const twin = { ...bot, id: "twin", agentUrl: bot.agentUrl.replace("idn_one", "idn_two") }
  store.update(raw => { raw.bots = [bot, twin] })
  const access = new QcaPeerAccess(store, { inspect: async () => ({ engineId: "engine", ownerAccountId: "user" }),
    registrationStatus: () => ({ ready: false }), sync() {} }, async (_, detail) => { prompt = detail; return true })
  expect(access.list().map(row => row.label)).toEqual(["Reviewer (global / tmpl_one / idn_one)", "Reviewer (global / tmpl_one / idn_two)"])
  await access.select(twin.id, server.id)
  expect(prompt).toContain("Reviewer (global / tmpl_one / idn_two)")
  expect(prompt).not.toContain("https://")
})
