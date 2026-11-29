import { expect, test } from "bun:test"
import { remoteA2aForwards } from "../src/main/remote.ts"
import { syncSshAgentCards, type SshAgentCard } from "../src/main/ssh-agent-cards.ts"
import type { AgentBackend, AgentInfo } from "../vendor/voxloom-agent-client/src/types.ts"

test("A2A forwards preserve the peer's card origin in both directions", () => {
  expect(remoteA2aForwards(47822, 47823)).toEqual([
    "-L", "127.0.0.1:47823:127.0.0.1:47823",
    "-R", "127.0.0.1:47822:127.0.0.1:47822",
  ])
  expect(() => remoteA2aForwards(47822, 47822)).toThrow()
  expect(() => remoteA2aForwards(47822, 65536)).toThrow()
})

test("each directory imports its peer's enabled owned Agents once and removes stale cards", async () => {
  function peer(name: string, port: number) {
    const agent = { kind: "local", enabled: true, access: "owner", agentId: name, ownerAccountId: name, ref: `${name}/${name}`, name, revision: 1 } as AgentInfo
    const rows = [agent, { ...agent, ref: `${name}/disabled`, enabled: false }, { ...agent, ref: "other/shared", access: "shared" }]
    const cards: Record<string, SshAgentCard> = {}
    const origin = `https://127.0.0.1:${port}`
    let issued = 0
    const backend = {
      agents: async () => rows,
      createA2aInvite: async (_ref, _revision, options) => {
        expect(options?.ssh).toBe(true)
        return { address: `${origin}/a2a/agents/${name}`, key: "test", tokenId: String(++issued), expiresAt: Date.now() + 86_400_000, certPin: "a".repeat(64) }
      },
    } satisfies Pick<AgentBackend, "agents" | "createA2aInvite">
    return { agent, rows, cards, origin, backend, issued: () => issued }
  }
  const local = peer("local", 47823), remote = peer("remote", 47824)
  const sync = (source: typeof local, target: typeof local) => syncSshAgentCards({
    source: source.backend, target: target.backend, origin: source.origin, cards: target.cards,
    save: (ref, card) => { if (card) target.cards[ref] = card; else delete target.cards[ref] },
    importCard: async (name) => {
      const ref = `${target.agent.name}/imported-${name}`
      target.rows.push({ ...target.agent, ref, name, kind: "a2a" })
      return ref
    },
    removeCard: async (ref) => { target.rows.splice(target.rows.findIndex(row => row.ref === ref), 1) },
  })
  await sync(local, remote)
  await sync(remote, local)
  await sync(local, remote)
  expect(local.rows.find(row => row.kind === "a2a")?.name).toBe("remote")
  expect(remote.rows.find(row => row.kind === "a2a")?.name).toBe("local")
  expect(local.issued()).toBe(1)
  expect(remote.issued()).toBe(1)
  local.agent.enabled = false
  await sync(local, remote)
  expect(remote.rows.some(row => row.kind === "a2a")).toBe(false)
})

test("one failed invite does not block MCP discovery or repeat successful imports on retry", async () => {
  const origin = "https://127.0.0.1:47824"
  const base = { kind: "local", enabled: true, ownerAccountId: "dev", revision: 1 } as AgentInfo
  const builder = { ...base, agentId: "builder", ref: "dev/builder", name: "Builder", mcpServers: ["knowloom"] }
  const blocked = { ...base, agentId: "offline", ref: "dev/offline", name: "Offline" }
  const cards: Record<string, SshAgentCard> = {}
  const targetRows: AgentInfo[] = []
  const descriptions: string[] = []
  const sync = () => syncSshAgentCards({
    origin, cards, sourceOwner: "dev", targetOwner: "desktop", machine: "devbox",
    source: {
      agents: async () => [blocked, builder],
      createA2aInvite: async ({ agentId }) => {
        if (agentId === "offline") throw new Error("invite unavailable")
        return { address: origin + "/a2a/agents/" + agentId, key: "k", tokenId: "invite", expiresAt: Date.now() + 86_400_000, certPin: "a".repeat(64) }
      },
    },
    target: { agents: async () => targetRows },
    importCard: async (name, _invite, receipt) => {
      descriptions.push(receipt!.description!)
      const ref = "desktop/card" + descriptions.length
      targetRows.push({ ...base, name, ref, ownerAccountId: "desktop", kind: "a2a" })
      return ref
    },
    removeCard: async ref => { targetRows.splice(targetRows.findIndex(row => row.ref === ref), 1) },
    save: (ref, card) => { if (card) cards[ref] = card; else delete cards[ref] },
  })
  await expect(sync()).rejects.toThrow()
  await expect(sync()).rejects.toThrow()
  expect(descriptions).toEqual(["MCP: knowloom."])
  builder.mcpServers = ["docs"]
  await expect(sync()).rejects.toThrow()
  expect(descriptions).toEqual(["MCP: knowloom.", "MCP: docs."])
  expect(targetRows.map(row => row.name)).toEqual(["Builder @devbox"])
})
