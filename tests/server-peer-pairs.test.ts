import { expect, spyOn, test } from "bun:test"
import type { A2aInvite, AgentBackend, AgentInfo } from "../vendor/voxloom-agent-client/src/index.ts"
import { ServerPeerPairs, type PeerEndpoint } from "../src/main/server-peer-pairs.ts"
import { sshPeerDescription, type SshPeerReceipt } from "../src/main/ssh-agent-cards.ts"
import { memorySettingsIo, parseSettings, SettingsStore, SSH_A2A_PORT, type ServerRecord } from "../src/main/settings.ts"

const servers: ServerRecord[] = ["a", "b", "c"].map((id, index) => ({ id: `srv-${id}`, host: `host-${id}`, name: id.toUpperCase(), collaborationPort: SSH_A2A_PORT + index }))
const [a, b, c] = servers as [ServerRecord, ServerRecord, ServerRecord]
const pin = "a".repeat(64)
const agent = (owner: string, id: string, kind = "local", enabled = true): AgentInfo => ({
  ownerAccountId: owner, agentId: id, ref: `${owner}/${id}`, kind, enabled, name: id, revision: 1, access: "owner", serviceProfile: "",
  callable: { submitTask: true, getTask: true, update: true },
})
async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  throw Error("Timed out waiting for the pair state.")
}

function fixture(confirmResult: boolean | Promise<boolean> = true) {
  const store = new SettingsStore(memorySettingsIo(JSON.stringify({ servers })))
  const opens: { target: string; port: number; signal: AbortSignal }[] = []
  const confirmed: string[][] = []
  const revoked: string[][] = []
  const removed: string[][] = []
  const imports: { botId: string; invite: A2aInvite; receipt: SshPeerReceipt | undefined }[] = []
  const online = new Set(servers.map(server => server.id))
  const busy = new Set<string>()
  const owners = new Map(servers.map(record => [record.id, `owner-${record.name}`]))
  const engines = new Map(servers.map(record => [record.id, `engine-${record.name}`]))
  const hangs = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>()
  const blockedMint = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>()
  const rows = new Map(servers.map(server => {
    const owner = `owner-${server.name}`
    return [server.id, [agent(owner, `agent-${server.name}`), agent(owner, "replica", "a2a"), agent(owner, "disabled", "local", false), agent("someone-else", "external")]]
  }))
  let next = 0
  const service = new ServerPeerPairs({
    store,
    registry: { async call<T>(id: string, fn: (backend: AgentBackend) => Promise<T>) {
      const record = servers.find(row => row.id === id)!
      if (!online.has(id)) throw Error("Offline.")
      return await fn({
        meta: async () => engines.has(id) ? { engine: { id: engines.get(id), publicKey: "p".repeat(43) } } : {},
        agents: async () => rows.get(id)!,
        createA2aInvite: async ({ agentId }: { agentId: string }) => {
          await blockedMint.get(id)?.promise
          return {
            address: `https://127.0.0.1:${record.collaborationPort}/a2a/agents/${agentId}`,
            tokenId: `token-${record.name}-${++next}`, key: `secret-${record.name}`, certPin: pin, expiresAt: Date.now() + 10_000_000,
          }
        },
        revokeA2aInvite: async (tokenId: string) => { revoked.push([id, tokenId]); return { tokenId, revoked: true } },
      } as unknown as AgentBackend)
    } },
    transfer: {
      async importSshCard(botId, name, invite, receipt) {
        imports.push({ botId, invite, receipt })
        const record = servers.find(row => row.id === botId)!
        const row = agent(`owner-${record.name}`, name.replaceAll(" ", "-"), "a2a")
        row.serviceProfile = { intro: sshPeerDescription(receipt!.marker) } as unknown as string
        row.a2aSummary = { host: `127.0.0.1:${receipt!.port}`, auth: "bearer", pinned: true, allowPrivate: false, skills: [] }
        rows.get(botId)!.push(row)
        return row.ref
      },
      async removeA2aAgent(botId, ref) {
        removed.push([botId, ref])
        rows.set(botId, rows.get(botId)!.filter(row => row.ref !== ref))
        return null
      },
    },
    endpoint: (botId): PeerEndpoint | undefined => {
      const record = servers.find(row => row.id === botId)
      if (record === undefined) return undefined
      return {
        record, owner: online.has(botId) ? owners.get(botId) : undefined, forwarding: online.has(botId),
        open: async (port, signal) => {
          opens.push({ target: botId, port, signal })
          if (busy.has(botId)) throw Error("The private SSH port is busy. Free it and reconnect.")
          const closed = Promise.withResolvers<void>()
          const stop = () => {
            const pending = hangs.get(botId)
            if (pending === undefined) closed.resolve()
            else void pending.promise.then(() => closed.resolve())
          }
          if (signal.aborted) stop()
          else signal.addEventListener("abort", stop, { once: true })
          return { closed: closed.promise }
        },
      }
    },
    async confirm(...names) { confirmed.push(names); return confirmResult },
    onChange() {},
    cardsChanged() {},
  })
  return { service, store, opens, imports, revoked, removed, online, busy, confirmed, owners, engines, hangs, rows, blockedMint }
}

test("defaults do not pair enrolled servers, and a denied native confirmation persists nothing", async () => {
  const f = fixture(false)
  f.service.start()
  try {
    expect(f.service.views().map(row => row.state)).toEqual(["off", "off", "off"])
    await expect(f.service.set(a.id, b.id, true)).rejects.toThrow("not confirmed")
    await expect(f.service.set(a.id, c.id + "unknown", true)).rejects.toThrow("enrolled")
    expect(f.confirmed).toEqual([["A (host-a)", "B (host-b)"]])
    expect(f.store.read().serverPeerPairs).toEqual([])
    expect(f.opens).toEqual([])
  } finally { await f.service.stop() }
})

test("one confirmed pair opens reciprocal routes and imports only the two owned Agents", async () => {
  const f = fixture()
  f.service.start()
  try {
    await f.service.set(b.id, a.id, true)
    await until(() => f.service.views()[0]?.state === "ready")
    expect(f.confirmed).toEqual([["A (host-a)", "B (host-b)"]])
    expect(f.opens.map(({ target, port }) => [target, port])).toEqual([[a.id, b.collaborationPort!], [b.id, a.collaborationPort!]])
    expect(f.imports.map(({ botId, invite, receipt }) => [botId, invite.address, invite.certPin, receipt?.owner])).toEqual([
      [b.id, `https://127.0.0.1:${a.collaborationPort}/a2a/agents/agent-A`, pin, "owner-B"],
      [a.id, `https://127.0.0.1:${b.collaborationPort}/a2a/agents/agent-B`, pin, "owner-A"],
    ])
    expect(JSON.stringify(f.store.read())).not.toContain("secret-")
    expect(f.service.views().map(row => row.state)).toEqual(["ready", "off", "off"])
    await f.service.set(a.id, b.id, false)
    expect(f.opens.every(route => route.signal.aborted)).toBe(true)
    expect(f.revoked.map(([id]) => id).sort()).toEqual([a.id, b.id])
    expect(f.removed.map(([id]) => id).sort()).toEqual([a.id, b.id])
    expect(f.store.read().serverPeerCards).toEqual([])
    expect(f.store.read().serverPeerPairs).toEqual([])
  } finally { await f.service.stop() }
})

test("one busy route aborts its peer and does not issue any credentials", async () => {
  const f = fixture()
  f.service.start()
  try {
    f.busy.add(b.id)
    await f.service.set(a.id, b.id, true)
    await until(() => f.service.views()[0]?.state === "failed")
    expect(f.service.views()[0]?.reason).toContain("busy")
    expect(f.opens).toHaveLength(2)
    expect(f.opens.every(route => route.signal.aborted)).toBe(true)
    expect(f.imports).toEqual([])
    expect(f.store.read().serverPeerCards).toEqual([])
  } finally { await f.service.stop() }
})

test("removing an offline endpoint closes the routes and journals only unfinished cleanup", async () => {
  const f = fixture()
  f.service.start()
  try {
    await f.service.set(a.id, b.id, true)
    await until(() => f.service.views()[0]?.state === "ready")
    f.online.delete(b.id)
    await f.service.remove(b.id)
    expect(f.opens.every(route => route.signal.aborted)).toBe(true)
    expect(f.store.read().serverPeerPairs).toEqual([])
    expect(f.revoked.map(([id]) => id)).toEqual([a.id])
    expect(f.removed.map(([id]) => id)).toEqual([a.id])
    expect(f.store.read().serverPeerCards).toHaveLength(2)
    expect(f.service.views()[0]?.reason).toContain("cleanup")
    f.online.add(b.id)
    f.service.changed()
    await until(() => f.store.read().serverPeerCards.length === 0)
    expect(f.opens).toHaveLength(2) // cleanup never opens an ungranted route
    expect(f.revoked.map(([id]) => id)).toEqual([a.id, b.id])
  } finally { await f.service.stop() }
})

test("settings canonicalize valid pairs and drop grants for unverified or unknown records", () => {
  const legacy = { id: "legacy", host: "legacy", name: "Legacy" }
  const result = parseSettings(JSON.stringify({
    servers: [...servers, legacy],
    serverPeerPairs: [
      { firstBotId: b.id, secondBotId: a.id, firstOwner: "owner-B", secondOwner: "owner-A" },
      { firstBotId: a.id, secondBotId: b.id, firstOwner: "owner-A", secondOwner: "owner-B" },
      { firstBotId: a.id, secondBotId: a.id }, { firstBotId: legacy.id, secondBotId: a.id },
      { firstBotId: "unknown", secondBotId: a.id }, { firstBotId: a.id, secondBotId: false },
    ],
  }))
  expect(result.serverPeerPairs).toEqual([{ firstBotId: a.id, secondBotId: b.id, firstOwner: "owner-A", secondOwner: "owner-B" }])
})

test("grant cannot silently reauthorize a changed owner or engine even with no existing Cards", async () => {
  const f = fixture()
  f.service.start()
  try {
    f.rows.set(a.id, [])
    f.rows.set(b.id, [])
    await f.service.set(a.id, b.id, true)
    await until(() => f.service.views()[0]?.state === "ready")
    expect(f.store.read().serverPeerCards).toEqual([])
    f.owners.set(a.id, "someone-else")
    f.service.changed()
    await until(() => f.service.views()[0]?.reason?.includes("signed-in account changed") === true)
    expect(f.opens.every(route => route.signal.aborted)).toBe(true)
    expect(f.opens).toHaveLength(2)
    await f.service.set(a.id, b.id, false)
    await f.service.set(a.id, b.id, true)
    await until(() => f.service.views()[0]?.state === "ready")
    f.engines.set(b.id, "replacement-engine")
    f.service.changed()
    await until(() => f.service.views()[0]?.reason?.includes("engine identity changed") === true)
    expect(f.opens).toHaveLength(4)
    expect(f.opens.every(route => route.signal.aborted)).toBe(true)
  } finally { await f.service.stop() }
})

test("disconnect waits for both owned forwards to close", async () => {
  const f = fixture()
  const closingA = Promise.withResolvers<void>()
  const closingB = Promise.withResolvers<void>()
  f.hangs.set(a.id, closingA)
  f.hangs.set(b.id, closingB)
  f.service.start()
  try {
    await f.service.set(a.id, b.id, true)
    await until(() => f.service.views()[0]?.state === "ready")
    let settled = false
    const done = f.service.set(a.id, b.id, false).then(() => { settled = true })
    expect(f.opens.every(route => route.signal.aborted)).toBe(true)
    expect(settled).toBe(false)
    closingA.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)
    closingB.resolve()
    await done
    expect(settled).toBe(true)
  } finally { closingA.resolve(); closingB.resolve(); await f.service.stop() }
})

test("losing the grant during invite mint revokes that invite without importing it", async () => {
  const f = fixture()
  const mint = Promise.withResolvers<void>()
  f.blockedMint.set(a.id, mint)
  f.service.start()
  try {
    await f.service.set(a.id, b.id, true)
    await until(() => f.opens.length === 2)
    await new Promise(resolve => setTimeout(resolve, 5))
    const off = f.service.set(a.id, b.id, false)
    mint.resolve()
    await off
    expect(f.imports).toEqual([])
    expect(f.revoked).toHaveLength(1)
    expect(f.store.read().serverPeerCards).toEqual([])
  } finally { mint.resolve(); await f.service.stop() }
})

test("older engines without stable identity can pair under the confirmed owners", async () => {
  const f = fixture()
  f.engines.delete(a.id)
  f.engines.delete(b.id)
  f.service.start()
  try {
    await f.service.set(a.id, b.id, true)
    await until(() => f.service.views()[0]?.state === "ready")
    expect(f.store.read().serverPeerPairs[0]).toEqual({ firstBotId: a.id, secondBotId: b.id, firstOwner: "owner-A", secondOwner: "owner-B" })
  } finally { await f.service.stop() }
})

test("a failed removal invalidates pending native pairing only for that server", async () => {
  const confirmation = Promise.withResolvers<boolean>()
  const f = fixture(confirmation.promise)
  const touched = f.service.set(a.id, b.id, true)
  const unrelated = f.service.set(b.id, c.id, true)
  await until(() => f.confirmed.length === 2)
  const write = spyOn(f.store, "update").mockImplementationOnce(() => { throw Error("Disk full") })
  try {
    await expect(f.service.remove(a.id)).rejects.toThrow("Disk full")
  } finally { write.mockRestore(); confirmation.resolve(true) }
  await expect(touched).rejects.toThrow("servers changed")
  await unrelated
  expect(f.store.read().serverPeerPairs.map(pair => [pair.firstBotId, pair.secondBotId])).toEqual([[b.id, c.id]])
  await f.service.set(a.id, b.id, true)
  expect(f.confirmed).toHaveLength(3)
  expect(f.store.read().serverPeerPairs).toHaveLength(2)
})

test("disconnect keeps manual copies of a paired card, even if the original was deleted", async () => {
  const f = fixture()
  f.service.start()
  try {
    await f.service.set(a.id, b.id, true)
    await until(() => f.service.views()[0]?.state === "ready")
    for (const target of [a, b]) {
      const saved = f.store.read().serverPeerCards.find(card => card.targetHost === target.host)!
      const rows = f.rows.get(target.id)!
      const original = rows.find(row => row.ref === saved.targetRef)!
      const copy = { ...original, agentId: "copy", ref: `${original.ownerAccountId}/copy` }
      f.rows.set(target.id, [...rows.filter(row => target === a || row !== original), copy])
    }
    await f.service.set(a.id, b.id, false)
    expect(f.removed.map(([target]) => target)).toEqual([a.id])
    expect(f.rows.get(a.id)?.some(row => row.agentId === "copy")).toBe(true)
    expect(f.rows.get(b.id)?.some(row => row.agentId === "copy")).toBe(true)
    expect(f.store.read().serverPeerCards).toEqual([])
  } finally { await f.service.stop() }
})
