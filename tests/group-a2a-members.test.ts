// Imported A2A Agents as group members (SDK 1.4.26, capability `groupA2aMembers`), main-process side: which picks are admitted, the machine named when
// an engine is too old, the SSH replicas that are never offered, the attested kind that must match, and the refusals in words.
import { describe, expect, test } from "bun:test"
import { GroupPeople } from "../src/main/group-people.ts"
import { sshReplicasOn, looksLikeSshReplica } from "../src/main/ssh-replicas.ts"
import { A2A_NO_CARD, A2A_OLD_ENGINE, A2A_UNSUPPORTED, NOT_OWNER_TEXT, a2aReplicaReason, a2aRefusalText } from "../src/shared/groups.ts"
import { AgentApiError, type AgentInfo } from "../vendor/voxloom-agent-client/src/index.ts"
import { setup } from "./fake-links.ts"

describe("an imported A2A Agent joins a group", () => {
  test("on the home engine: admitted with the capability, shown as a2a, the group says its home takes them", async () => {
    const s = setup({ servers: 0 })
    const imp = s.local.addAgent("imp", "Provider Agent")
    s.local.a2a.add("imp")
    const view = await s.groups.create("voxloom", { name: "Room", agents: [imp] })
    expect(view.members.filter((m) => m.kind === "agent")).toMatchObject([{ name: "Provider Agent", agentKind: "a2a" }])
    expect(view.a2aMembers).toBe(true)
    expect(JSON.stringify(view)).not.toMatch(/provider\.example|cardUrl|bearer/u)
  })

  test("from the person's other machine: the owner attests kind a2a, the home adds it, and the kind comes back on the member", async () => {
    const s = setup({ servers: 1 })
    const remote = s.servers[0]!
    const imp = remote.addAgent("imp", "Remote import")
    remote.a2a.add("imp")
    const view = await s.groups.create("voxloom", { name: "Room", agents: [imp] })
    expect(remote.calls).toContain("attestGroupAgent")
    expect(view.members.find((m) => m.kind === "agent")).toMatchObject({ agentKind: "a2a", machine: "devbox-1" })
    // Adding it later to an existing room takes the same path.
    const local = s.local.addAgent("a", "Builder")
    const room = await s.groups.create("voxloom", { name: "Second", agents: [local] })
    expect((await s.groups.addAgents("voxloom", room.groupId, [imp])).members.filter((m) => m.kind === "agent" && m.agentKind === "a2a")).toHaveLength(1)
  })

  test("an attestation of another kind than the one expected is refused", async () => {
    const s = setup({ servers: 1 })
    const remote = s.servers[0]!
    const imp = remote.addAgent("imp", "Remote import")
    remote.a2a.add("imp")
    const attest = remote.attestGroupAgent.bind(remote)
    remote.attestGroupAgent = async (ref) => { const result = await attest(ref); return { ...result, body: { ...result.body, kind: "local" as const } } }
    await expect(s.groups.create("voxloom", { name: "Room", agents: [imp] })).rejects.toMatchObject({ code: "not_granted", message: expect.stringContaining("different Agent") })
    expect(await s.groups.list()).toEqual([])
  })

  test("the machine that holds the import is too old: the sentence names it and nothing is asked of the engines", async () => {
    const s = setup({ servers: 1 })
    const remote = s.servers[0]!
    const imp = remote.addAgent("imp", "Remote import")
    remote.a2a.add("imp")
    remote.a2aMembersCapability = false
    s.restart(remote.botId)
    await expect(s.groups.create("voxloom", { name: "Room", agents: [imp] })).rejects.toMatchObject({ code: "unsupported", message: expect.stringMatching(/VoxLoom on devbox-1 is too old/u) })
    expect(remote.calls).not.toContain("attestGroupAgent")
    expect(await s.groups.list()).toEqual([])
  })

  test("the group's home is too old: the sentence names the home, and a local Agent still joins", async () => {
    const s = setup({ servers: 1 })
    const remote = s.servers[0]!
    const imp = s.local.addAgent("imp", "Local import")
    s.local.a2a.add("imp")
    remote.a2aMembersCapability = false
    s.restart(remote.botId)
    const plain = remote.addAgent("a", "Builder")
    const room = await s.groups.create(remote.botId, { name: "On the server", agents: [plain] })
    await expect(s.groups.addAgents(remote.botId, room.groupId, [imp])).rejects.toMatchObject({ code: "unsupported", message: expect.stringMatching(/VoxLoom on devbox-1, where this group lives, is too old/u) })
    expect(room.a2aMembers).toBe(false)
  })

  test("an engine older than 1.4.26 answers the old way: not_owner becomes a sentence about updating, only when an A2A Agent was involved", () => {
    expect(a2aRefusalText("not_granted", "not_owner", true)).toBe(A2A_OLD_ENGINE)
    expect(a2aRefusalText("invalid_request", "invalid_attestation", true)).toBe(A2A_OLD_ENGINE)
    expect(a2aRefusalText("invalid_request", "invalid_body", true)).toBe(A2A_OLD_ENGINE)
    expect(a2aRefusalText("not_granted", "not_owner", false)).toBeNull()
    expect(a2aRefusalText("not_granted", "a2a_unsupported", false)).toBe(A2A_UNSUPPORTED)
    expect(a2aRefusalText("invalid_request", "a2a_card_missing", false)).toBe(A2A_NO_CARD)
  })

  test("an engine's own a2a_unsupported answer reaches the caller in words", async () => {
    const s = setup({ servers: 0 })
    const imp = s.local.addAgent("imp", "Local import")
    s.local.a2a.add("imp")
    s.local.failures.createGroup = [new AgentApiError("not_granted", "raw engine text", 403, "a2a_unsupported")]
    await expect(s.groups.create("voxloom", { name: "Room", agents: [imp] })).rejects.toMatchObject({ message: A2A_UNSUPPORTED })
  })

  test("an import without a card, a disabled one and someone else's are refused with their own reasons", async () => {
    const s = setup({ servers: 0 })
    const imp = s.local.addAgent("imp", "Local import")
    s.local.a2a.add("imp")
    const rows = s.local.agents.bind(s.local)
    s.local.agents = async () => (await rows()).map((row) => ({ ...row, callable: { ...row.callable, submitTask: false } }) as AgentInfo)
    await expect(s.groups.create("voxloom", { name: "Room", agents: [imp] })).rejects.toMatchObject({ code: "invalid_request", message: A2A_NO_CARD })
    s.local.agents = async () => (await rows()).map((row) => ({ ...row, enabled: false }) as AgentInfo)
    await expect(s.groups.create("voxloom", { name: "Room", agents: [imp] })).rejects.toMatchObject({ message: expect.stringContaining("disabled") })
    await expect(s.groups.create("voxloom", { name: "Room", agents: [{ ownerAccountId: "someone-else", agentId: "imp" }] })).rejects.toMatchObject({ message: expect.stringContaining(NOT_OWNER_TEXT) })
    expect(s.world.groups.size).toBe(0)
  })
})

describe("SSH replicas are not imports", () => {
  const replicaOf = (s: ReturnType<typeof setup>): AgentInfo => {
    const row = { ref: "acct-local/replica", ownerAccountId: "acct-local", agentId: "replica", revision: 1, name: "Builder @devbox-1", access: "owner", serviceProfile: "a2a", kind: "a2a", enabled: true, callable: { submitTask: true, getTask: true, update: true }, a2aSummary: { host: "127.0.0.1:47900", auth: "bearer", pinned: true, allowPrivate: false, skills: [] } } as AgentInfo
    const rows = s.local.agents.bind(s.local)
    s.local.agents = async () => [...(await rows()), row]
    return row
  }

  test("a replica the settings know is refused with the machine of the real Agent, and the engine is never asked to add it", async () => {
    const s = setup({ servers: 1, sshReplicas: (botId) => new Map(botId === "voxloom" ? [["acct-local/replica", "devbox-1"]] : []) })
    replicaOf(s)
    await expect(s.groups.create("voxloom", { name: "Room", agents: [{ ownerAccountId: "acct-local", agentId: "replica" }] })).rejects.toMatchObject({ message: a2aReplicaReason("devbox-1") })
    expect(s.local.calls).not.toContain("createGroup")
  })

  test("one that only has the shape of a replica (loopback forward, pinned, keyed, not allowPrivate) is refused too", async () => {
    const s = setup({ servers: 0 })
    const row = replicaOf(s)
    expect(looksLikeSshReplica(row)).toBe(true)
    expect(looksLikeSshReplica({ ...row, a2aSummary: { ...row.a2aSummary!, allowPrivate: true } })).toBe(false)
    expect(looksLikeSshReplica({ ...row, a2aSummary: { ...row.a2aSummary!, host: "provider.example" } })).toBe(false)
    await expect(s.groups.create("voxloom", { name: "Room", agents: [{ ownerAccountId: "acct-local", agentId: "replica" }] })).rejects.toMatchObject({ message: expect.stringContaining("pick it under") })
  })

  test("the stored cards name the replicas of an engine and where the real Agent lives", () => {
    const settings = {
      servers: [{ id: "srv-1", name: "devbox", host: "devbox.example" }],
      sshAgentCards: { "srv-1|srv-1|acct-s1|acct-local|acct-s1/builder": { ref: "acct-local/r1" }, "srv-1|voxloom|acct-local|acct-s1|acct-local/mine": { ref: "acct-s1/r2" } },
      serverPeerCards: [],
    } as never
    expect([...sshReplicasOn(settings, "voxloom", "acct-local")]).toEqual([["acct-local/r1", "devbox"]])
    expect([...sshReplicasOn(settings, "srv-1", "acct-s1")]).toEqual([["acct-s1/r2", "This computer"]])
  })
})

describe("adding and joining with an import", () => {
  test("Add my Agent proposes an import of another engine of the group, and an old home's answer is a sentence", async () => {
    const s = setup({ servers: 1 })
    const remote = s.servers[0]!
    const imp = remote.addAgent("imp", "Remote import")
    remote.a2a.add("imp")
    const plain = remote.addAgent("a", "Builder")
    const room = await s.groups.create(remote.botId, { name: "On the server", agents: [plain] })
    const people = new GroupPeople({ registry: s.registry, groups: s.groups, links: s.links, localBotId: "voxloom", clipboard: { readText: async () => "" } })
    remote.a2aMembersCapability = false
    s.restart(remote.botId)
    await expect(people.addMyAgents(remote.botId, room.groupId, [imp])).rejects.toMatchObject({ message: expect.stringContaining("too old") })
  })
})
