// The person link and the group links of the main process (src/main/group-links.ts), against a world of scripted engines (tests/fake-links.ts):
// the person link kept in step with the connected engines (idempotent; a failing engine is that engine's state), the call sequence of adding an
// Agent that lives on another engine with each partial failure, moving the home, the forced takeover that only a native confirmation allows,
// healing a link left behind, and what removing a server cleans up.
import { describe, expect, test } from "bun:test"
import { GroupPeople } from "../src/main/group-people.ts"
import { setup, legacyGroup } from "./fake-links.ts"
import { ACCOUNT_APART, LEGACY_GROUP_TEXT, NO_HOST_ADDRESS, notConnectedText } from "../src/shared/groups.ts"

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe("the person link", () => {
  test("one statement over the connected engines, signed by each and stored on each; the id is made once; a second pass does nothing", async () => {
    const s = setup({ servers: 2 })
    await s.links.sync()
    expect(s.personId.value).toMatch(/^fb-[a-f0-9]{24}$/u)
    const id = s.personId.value
    for (const engine of [s.local, ...s.servers]) {
      const held = [...engine.signed.values()]
      expect(held).toHaveLength(1)
      expect(held[0]!.link.personId).toBe(id!)
      expect(held[0]!.link.accounts.map((account) => account.accountId).sort()).toEqual(["acct-local", "acct-s1", "acct-s2"])
      expect(held[0]!.signatures).toHaveLength(3)
    }
    const writes = (): number => [s.local, ...s.servers].reduce((n, engine) => n + engine.log.filter((entry) => entry === "signPersonLink" || entry === "putPersonLink").length, 0)
    const before = writes()
    await s.links.sync()
    expect(writes()).toBe(before) // nothing signed, nothing stored again
    expect(s.personId.value).toBe(id)
    const view = await s.links.view()
    expect(view.machines.map((m) => [m.name, m.link, m.canHost])).toEqual([["This computer", "linked", true], ["devbox-1", "linked", true], ["devbox-2", "linked", true]])
    // Names and booleans only: no engine id, key, address or pin.
    expect(JSON.stringify(view)).not.toMatch(/eng-|pk-|127\.0\.0\.1|certPin|aaaa/u)
  })

  test("the account's groups are listed, but its server, which other people use too, is not made one person with this computer", async () => {
    const s = setup({ servers: 2, account: "srv-2" })
    await s.links.sync()
    expect([...s.local.signed.values()][0]!.link.accounts.map((a) => a.accountId).sort()).toEqual(["acct-local", "acct-s1"])
    expect(s.servers[1]!.signed.size).toBe(0)
    expect((await s.links.view()).machines.find((m) => m.botId === "srv-2")).toMatchObject({ state: "ready", canHost: false, hostReason: ACCOUNT_APART })
    const { groupId } = await s.servers[1]!.createGroup({ name: "Weekend", agents: [] })
    expect((await s.groups.list()).map((group) => group.groupId)).toEqual([groupId])
  })

  test("an engine that cannot sign is that engine's state; the others are linked without it; it is linked on the next pass", async () => {
    const s = setup({ servers: 2 })
    s.servers[0]!.failures.signPersonLink = [new Error("signing is down")]
    await s.links.sync()
    const view = await s.links.view()
    expect(view.machines.find((m) => m.botId === "srv-1")).toMatchObject({ link: "failed", reason: expect.stringContaining("signing is down") })
    expect(view.machines.find((m) => m.botId === "voxloom")!.link).toBe("linked")
    expect([...s.local.signed.values()][0]!.link.accounts.map((a) => a.accountId).sort()).toEqual(["acct-local", "acct-s2"])
    expect(s.servers[0]!.signed.size).toBe(0)
    await s.links.sync()
    expect((await s.links.view()).machines.every((m) => m.link === "linked")).toBe(true)
    expect([...s.servers[0]!.signed.values()][0]!.link.accounts).toHaveLength(3)
  })

  test("an engine that refuses the statement fails alone; an engine that is not connected or has no group links is stated, not an error", async () => {
    const s = setup({ servers: 2 })
    s.servers[1]!.failures.putPersonLink = [new Error("disk full")]
    s.up.set("srv-1", false)
    await s.links.sync()
    const view = await s.links.view()
    expect(view.machines.find((m) => m.botId === "srv-1")).toMatchObject({ state: "not_connected", canHost: false })
    expect(view.machines.find((m) => m.botId === "srv-2")).toMatchObject({ link: "failed", reason: expect.stringContaining("disk full") })
    s.servers[1]!.linksCapability = false
    s.restart("srv-2")
    s.up.set("srv-1", true)
    await s.links.sync({ force: true })
    expect((await s.links.view()).machines.find((m) => m.botId === "srv-2")).toMatchObject({ link: "unsupported", canHost: false })
  })

  test("an engine that advertises no link address cannot host, and says what is missing", async () => {
    const s = setup({ servers: 1, serverLinks: false })
    await s.links.sync()
    const machine = (await s.links.view()).machines.find((m) => m.botId === "srv-1")!
    expect(machine).toMatchObject({ link: "linked", canHost: false, hostReason: NO_HOST_ADDRESS })
  })

  test("a server that is removed leaves the statement; alone, the person link is deleted", async () => {
    const s = setup({ servers: 1 })
    await s.links.sync()
    s.removed.add("srv-1")
    await s.links.sync({ force: true })
    expect(s.local.log.filter((entry) => entry === "deletePersonLink")).toHaveLength(1)
    expect(s.local.signed.size).toBe(0)
  })
})

describe("adding an Agent that lives on another engine", () => {
  async function ready() {
    const s = setup({ servers: 1 })
    const a1 = s.local.addAgent("a1", "Alpha")
    const b1 = s.servers[0]!.addAgent("b1", "Beta")
    await s.links.sync()
    const group = await s.groups.create("voxloom", { name: "Two machines", agents: [a1] })
    return { s, a1, b1, group }
  }

  test("attest on the member's engine, add on the home, put the link on the member's engine: in that order, once each", async () => {
    const { s, b1, group } = await ready()
    s.local.log.length = 0; s.servers[0]!.log.length = 0
    const view = await s.groups.addAgents("voxloom", group.groupId, [b1])
    expect(s.servers[0]!.log.slice(0, 1)).toEqual(["attest:b1"])
    expect(s.local.log).toEqual(["addRemote"])
    expect(s.servers[0]!.log).toEqual(["attest:b1", `put:${group.groupId.slice(-2)}`])
    expect(view.members.filter((m) => m.kind === "agent").map((m) => m.kind === "agent" ? m.name : "")).toEqual(["Alpha", "Beta"])
    expect(view.members.find((m) => m.kind === "agent" && m.name === "Beta")).toMatchObject({ machine: "devbox-1" })
    expect(s.servers[0]!.holds.has(group.groupId)).toBe(true)
    // The token never reaches the page, the logs or the view.
    expect(JSON.stringify(view)).not.toMatch(/tok-|pk-|eng-|127\.0\.0\.1|certPin/u)
  })

  test("a second Agent of an engine that is already linked needs no new link", async () => {
    const { s, b1, group } = await ready()
    const b2 = s.servers[0]!.addAgent("b2", "Gamma")
    await s.groups.addAgents("voxloom", group.groupId, [b1])
    s.servers[0]!.log.length = 0
    await s.groups.addAgents("voxloom", group.groupId, [b2])
    expect(s.servers[0]!.log).toEqual(["attest:b2"])
  })

  test("a link that cannot be put at first is tried again with the same token, and the member stays", async () => {
    const { s, b1, group } = await ready()
    s.servers[0]!.failures.putGroupLink = [new Error("busy"), new Error("busy")]
    const view = await s.groups.addAgents("voxloom", group.groupId, [b1])
    expect(s.servers[0]!.log.filter((entry) => entry.startsWith("put:"))).toHaveLength(3)
    expect(s.local.log.filter((entry) => entry.startsWith("mint:"))).toHaveLength(0)
    expect(view.members.some((m) => m.kind === "agent" && m.name === "Beta")).toBe(true)
  })

  test("a link that fails every attempt is re-minted once; if the new one works the member stays", async () => {
    const { s, b1, group } = await ready()
    s.servers[0]!.failures.putGroupLink = [new Error("a"), new Error("b"), new Error("c")]
    const view = await s.groups.addAgents("voxloom", group.groupId, [b1])
    expect(s.local.log.filter((entry) => entry.startsWith("mint:"))).toHaveLength(1)
    expect(view.members.some((m) => m.kind === "agent" && m.name === "Beta")).toBe(true)
    expect(s.servers[0]!.holds.has(group.groupId)).toBe(true)
  })

  test("a link that can never be put takes the member out again and says so", async () => {
    const { s, b1, group } = await ready()
    s.servers[0]!.failures.putGroupLink = Array.from({ length: 6 }, () => new Error("the forward is down"))
    await expect(s.groups.addAgents("voxloom", group.groupId, [b1])).rejects.toMatchObject({ message: expect.stringMatching(/could not be connected to the group \(the forward is down\), so its Agent was taken out again/u) })
    expect(s.local.log).toContain("removeGroupAgent:b1")
    const after = await s.groups.get("voxloom", group.groupId)
    expect(after.members.some((m) => m.kind === "agent" && m.name === "Beta")).toBe(false)
  })

  test("if the member cannot be taken out either, the message says it is in the group and cannot connect", async () => {
    const { s, b1, group } = await ready()
    s.servers[0]!.failures.putGroupLink = Array.from({ length: 6 }, () => new Error("down"))
    s.local.failures.removeGroupAgent = [new Error("home busy")]
    await expect(s.groups.addAgents("voxloom", group.groupId, [b1])).rejects.toMatchObject({ message: expect.stringContaining("it is in the group but cannot connect or answer. Remove it in Members.") })
  })

  test("an engine that would not vouch, or a home that refuses, stops the sequence where it is and changes nothing before", async () => {
    const { s, b1, group } = await ready()
    s.servers[0]!.failures.attestGroupAgent = [new Error("not yours")]
    await expect(s.groups.addAgents("voxloom", group.groupId, [b1])).rejects.toMatchObject({ message: expect.stringContaining("would not vouch") })
    expect(s.local.log.includes("addRemote")).toBe(false)
    s.local.failures.addRemoteGroupAgents = [new Error("no person link")]
    await expect(s.groups.addAgents("voxloom", group.groupId, [b1])).rejects.toMatchObject({ message: "no person link" })
    expect(s.servers[0]!.holds.size).toBe(0)
  })

  test("a group made before groups spanned machines says why Agents of other machines cannot join, and asks nothing of any engine", async () => {
    const s = setup({ servers: 1 })
    const a1 = s.local.addAgent("a1", "Alpha")
    const b1 = s.servers[0]!.addAgent("b1", "Beta")
    await s.links.sync()
    const id = legacyGroup(s.world, s.local, "Old group", a1)
    await s.groups.list()
    await expect(s.groups.addAgents("voxloom", id, [b1])).rejects.toMatchObject({ message: LEGACY_GROUP_TEXT })
    expect(s.servers[0]!.log).not.toContain("attest:b1")
    expect((await s.groups.get("voxloom", id)).place.legacy).toBe(true)
  })

  test("two servers do not reach each other: an Agent of one cannot join a group that lives on the other, and nothing is asked", async () => {
    const s = setup({ servers: 2 })
    const b1 = s.servers[0]!.addAgent("b1", "Beta")
    const c1 = s.servers[1]!.addAgent("c1", "Gamma")
    await s.links.sync()
    const group = await s.groups.create("srv-1", { name: "On a server", agents: [b1] })
    await expect(s.groups.addAgents("srv-1", group.groupId, [c1])).rejects.toMatchObject({ message: expect.stringContaining("cannot join a group that lives on devbox-1") })
    expect(s.servers[1]!.log).not.toContain("attest:c1")
  })

  test("a host that advertises no address cannot take Agents of other machines", async () => {
    const s = setup({ servers: 1 })
    s.local.link = undefined
    const a1 = s.local.addAgent("a1", "Alpha")
    const b1 = s.servers[0]!.addAgent("b1", "Beta")
    await s.links.sync()
    const group = await s.groups.create("voxloom", { name: "G", agents: [a1] })
    await expect(s.groups.addAgents("voxloom", group.groupId, [b1])).rejects.toMatchObject({ message: expect.stringContaining("cannot host a group that other machines join") })
  })

  test("create with Agents of two machines: the group is made on the machine it lives on, the other machine's Agent joins through the links", async () => {
    const { s, a1, b1 } = await ready()
    const view = await s.groups.create("voxloom", { name: "Both", agents: [a1, b1] })
    expect(view.members.filter((m) => m.kind === "agent")).toHaveLength(2)
    expect(view.place).toMatchObject({ homeName: "This computer", viaHome: true })
    const onServer = await s.groups.create("srv-1", { name: "There", agents: [b1, a1] })
    expect(onServer.place).toMatchObject({ homeName: "devbox-1" })
  })

  test("a desktop home sequences two remote Agents without adding a desktop Agent, then sets the chosen remote facilitator", async () => {
    const s = setup({ servers: 2 })
    const left = s.servers[0]!.addAgent("a", "Dev")
    const right = s.servers[1]!.addAgent("b", "Review")
    const routing = { policy: "facilitator" as const, facilitator: right }
    const view = await s.groups.create("voxloom", { name: "Two peers", agents: [left, right], routing })
    expect(view.members.filter(member => member.kind === "agent").map(member => member.agent)).toEqual([left, right])
    expect(view.routing).toEqual(routing)
    expect(s.servers.every(engine => engine.holds.has(view.groupId))).toBe(true)
    expect(s.local.log.some(call => call.startsWith("attest:"))).toBe(false)
    const one = await s.groups.create("voxloom", { name: "Just Dev", agents: [left] })
    expect(one.routing.policy).toBe("single")
    // Without any Agent: a group for friends, who are invited next.
    expect((await s.groups.create("voxloom", { name: "None", agents: [] })).members.some(member => member.kind === "agent")).toBe(false)
  })

  test("adding a managed QCA to an SSH home takes the desktop owner's attestation and its live registration", async () => {
    let registered = true
    const agent = { ownerAccountId: "acct-local", agentId: "cloud" }
    const s = setup({ qcaTargets: () => [{ botId: "cloud", name: "Cloud", state: registered ? "ready" : "not_registered", agent: registered ? agent : null }] })
    s.local.addAgent("cloud", "Cloud")
    s.local.qca.add("cloud")
    const remote = s.servers[0]!.addAgent("a", "Dev")
    const group = await s.groups.create("srv-1", { name: "One", agents: [remote] })
    registered = false
    await expect(s.groups.addAgents("srv-1", group.groupId, [agent])).rejects.toMatchObject({ message: expect.stringContaining("Not registered") })
    expect(s.servers[0]!.calls).not.toContain("addRemoteGroupAgents")
    registered = true
    const joined = await s.groups.addAgents("srv-1", group.groupId, [agent])
    expect(joined.members.find(m => m.kind === "agent" && m.agent.agentId === "cloud")).toMatchObject({ agentKind: "qca", machine: "This computer" })
    expect(s.local.holds.has(group.groupId)).toBe(true)
    expect(s.local.log).toContain("attest:cloud")
    const onlyCloud = await s.groups.create("srv-1", { name: "Only cloud", agents: [agent] })
    expect(onlyCloud.members.filter(m => m.kind === "agent")).toHaveLength(1)
    expect(onlyCloud.routing.policy).toBe("single")
  })

  test("a private SSH QCA target cannot join through create, Members or Add my Agent", async () => {
    const desktop = { ownerAccountId: "acct-local", agentId: "cloud" }
    const s = setup({ qcaTargets: () => [{ botId: "cloud", name: "Cloud", state: "ready", agent: desktop }] })
    const server = s.servers[0]!
    const target = server.addAgent("cloud", "Private QCA connection")
    server.qca.add(target.agentId)
    const ordinary = server.addAgent("a", "Dev")
    const existing = await s.groups.create(server.botId, { name: "Dev room", agents: [ordinary] })
    const people = new GroupPeople({ registry: s.registry, groups: s.groups, links: s.links, localBotId: "voxloom", clipboard: { readText: async () => "" } })
    const refused = { code: "not_granted", message: expect.stringContaining("This computer") }
    await expect(s.groups.create(server.botId, { name: "Wrong source", agents: [target] })).rejects.toMatchObject(refused)
    await expect(s.groups.addAgents(server.botId, existing.groupId, [target])).rejects.toMatchObject(refused)
    await expect(s.groups.create("voxloom", { name: "Wrong proof", agents: [target] })).rejects.toMatchObject(refused)
    await expect(people.addMyAgents(server.botId, existing.groupId, [target])).rejects.toMatchObject(refused)
    expect(s.world.groups.size).toBe(1)
    expect(server.calls).not.toContain("addGroupAgents")
    expect(server.calls).not.toContain("attestGroupAgent")
    // A real owned local Agent on the server can share an opaque id with a desktop QCA.
    server.qca.delete(target.agentId)
    expect((await s.groups.addAgents(server.botId, existing.groupId, [target])).agentCount).toBe(2)
  })

  test("an unsupported member engine or a mismatched attestation leaves no provisional group", async () => {
    const s = setup({ servers: 1 })
    const remote = s.servers[0]!
    const target = remote.addAgent("r", "Remote")
    remote.linksCapability = false
    await expect(s.groups.create("voxloom", { name: "Old engine", agents: [target] })).rejects.toMatchObject({ code: "unsupported" })
    remote.linksCapability = true
    s.restart(remote.botId)
    const attest = remote.attestGroupAgent.bind(remote)
    remote.attestGroupAgent = async ref => {
      const result = await attest(ref)
      return { ...result, body: { ...result.body, agentId: "another" } }
    }
    await expect(s.groups.create("voxloom", { name: "Changed owner", agents: [target] })).rejects.toMatchObject({ code: "not_granted" })
    expect(await s.groups.list()).toEqual([])
  })

  test.each(["account", "engine"])("a home %s change during a remote member's attestation leaves no group", async change => {
    const s = setup()
    const server = s.servers[0]!
    const agent = server.addAgent("dev", "Dev")
    const attest = server.attestGroupAgent.bind(server)
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    server.attestGroupAgent = async ref => {
      started.resolve()
      await release.promise
      return await attest(ref)
    }
    const creating = s.groups.create("voxloom", { name: "Review", agents: [agent] })
    await started.promise
    if (change === "account") Object.assign(s.local, { accountId: "another-owner" })
    else s.restart("voxloom")
    release.resolve()
    await expect(creating).rejects.toMatchObject({ code: "unavailable", message: expect.stringContaining("Refresh") })
    expect(s.world.groups.size).toBe(0)
    expect(s.local.calls).not.toContain("createGroup")
  })

  test("a join or final routing failure reports the existing group and how to recover it", async () => {
    const { s, a1, b1 } = await ready()
    s.local.failures.addRemoteGroupAgents = [new Error("nope")]
    await expect(s.groups.create("voxloom", { name: "Half", agents: [a1, b1] })).rejects.toMatchObject({ message: expect.stringMatching(/Half.+created.+Members/u) })
    const existing = (await s.groups.list())[0]!
    expect((await s.groups.addAgents("voxloom", existing.groupId, [b1])).agentCount).toBe(2)
    s.local.failures.updateGroup = [new Error("could not save")]
    await expect(s.groups.create("voxloom", { name: "Routing", agents: [b1] })).rejects.toMatchObject({ message: expect.stringMatching(/Routing.+created.+Members/u) })
    expect((await s.groups.list()).map(row => row.name).sort()).toEqual(["Half", "Routing", "Two machines"])
  })
})

describe("moving the home", () => {
  async function linked() {
    const s = setup({ servers: 1 })
    const a1 = s.local.addAgent("a1", "Alpha")
    const b1 = s.servers[0]!.addAgent("b1", "Beta")
    await s.links.sync()
    const group = await s.groups.create("voxloom", { name: "Move me", agents: [a1, b1] })
    await s.groups.list()
    return { s, group }
  }

  test("the old home hands over, the new home mints a token for the old one, and the old one is pointed at the new", async () => {
    const { s, group } = await linked()
    s.local.log.length = 0; s.servers[0]!.log.length = 0
    const view = await s.groups.move(group.groupId, "srv-1")
    expect(s.local.log[0]).toBe(`handoff:${s.servers[0]!.engineId}`)
    expect(s.servers[0]!.log).toContain(`mint:${s.local.engineId}`)
    expect(s.local.log.some((entry) => entry.startsWith("put:"))).toBe(true)
    expect(view.place).toMatchObject({ homeName: "devbox-1", viaHome: true, homeBotId: "srv-1" })
    const listed = await s.groups.list()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ botId: "srv-1", place: { homeName: "devbox-1" } })
  })

  test("a machine that cannot be pointed now is said, and healed on a later pass", async () => {
    const { s, group } = await linked()
    s.local.failures.putGroupLink = Array.from({ length: 6 }, () => new Error("busy"))
    await expect(s.groups.move(group.groupId, "srv-1")).rejects.toMatchObject({ message: expect.stringContaining("This computer could not be pointed at it") })
    expect((await s.groups.get("srv-1", group.groupId)).place.viaHome).toBe(true)
    await s.links.heal()
    expect(s.local.holds.get(group.groupId)!.homeEngineId).toBe(s.servers[0]!.engineId)
  })

  test("a target that cannot host, and a hand-over the old home refuses, change nothing", async () => {
    const { s, group } = await linked()
    s.servers[0]!.link = undefined
    s.restart("srv-1")
    await expect(s.groups.move(group.groupId, "srv-1")).rejects.toMatchObject({ message: expect.stringContaining("cannot host") })
    s.servers[0]!.link = { origin: "https://127.0.0.1:47824" }
    s.restart("srv-1")
    s.local.failures.handoffGroupHome = [new Error("replica_behind: the copy is not complete")]
    await expect(s.groups.move(group.groupId, "srv-1")).rejects.toMatchObject({ message: expect.stringContaining("The group was not moved") })
    expect((await s.groups.list())[0]!.place.homeName).toBe("This computer")
  })

  test("management waits for a home that is not connected, with the machine named", async () => {
    const { s, group } = await linked()
    s.up.set("voxloom", false)
    await expect(s.groups.update("voxloom", group.groupId, { name: "x" })).rejects.toMatchObject({ message: notConnectedText("This computer") })
    await expect(s.groups.addAgents("voxloom", group.groupId, [{ ownerAccountId: "acct-local", agentId: "a1" }])).rejects.toMatchObject({ message: notConnectedText("This computer") })
  })
})

describe("taking the group over while the home is away", () => {
  async function awayHome() {
    const s = setup({ servers: 1 })
    const a1 = s.local.addAgent("a1", "Alpha")
    const b1 = s.servers[0]!.addAgent("b1", "Beta")
    await s.links.sync()
    const group = await s.groups.create("voxloom", { name: "Away", agents: [a1, b1] })
    await s.groups.list()
    s.up.set("voxloom", false)
    s.world.away.add(s.local.engineId)
    return { s, group }
  }

  test("without the native confirmation the engine is asked only without force, and nothing is taken over", async () => {
    const { s, group } = await awayHome()
    await expect(s.groups.takeover(group.groupId, "srv-1")).rejects.toMatchObject({ code: "not_granted", message: expect.stringContaining("not confirmed") })
    expect(s.servers[0]!.log.filter((entry) => entry.startsWith("takeover:"))).toEqual(["takeover:false"])
    expect(s.confirmations).toHaveLength(1)
    expect(s.confirmations[0]).toMatchObject({ group: "Away", machine: "devbox-1", cost: expect.stringContaining("posts only the old home had are lost") })
  })

  test("confirmed: the copy takes over with force, once, and the group is read through it as its home", async () => {
    const { s, group } = await awayHome()
    s.confirm.answer = true
    const view = await s.groups.takeover(group.groupId, "srv-1")
    expect(s.servers[0]!.log.filter((entry) => entry.startsWith("takeover:"))).toEqual(["takeover:false", "takeover:true"])
    expect(view.place).toMatchObject({ homeName: "devbox-1", viaHome: true })
  })

  test("a home that answers is not taken over: the message says to move it instead", async () => {
    const { s, group } = await awayHome()
    s.up.set("voxloom", true)
    s.world.away.delete(s.local.engineId)
    s.confirm.answer = true
    await expect(s.groups.takeover(group.groupId, "srv-1")).rejects.toMatchObject({ message: expect.stringContaining("use Move this group instead") })
    expect(s.servers[0]!.log).not.toContain("takeover:true")
    expect(s.confirmations).toHaveLength(0)
  })

  test("the old home that returns is pointed at the new one by the next heal pass", async () => {
    const { s, group } = await awayHome()
    s.confirm.answer = true
    await s.groups.takeover(group.groupId, "srv-1")
    s.up.set("voxloom", true)
    s.world.away.delete(s.local.engineId)
    await s.links.heal()
    expect(s.local.holds.get(group.groupId)?.homeEngineId).toBe(s.servers[0]!.engineId)
  })
})

describe("healing and removing a machine", () => {
  test("a member engine that was given no link (the token was minted, the app stopped) is pointed at the home; a link of an engine without Agents there is removed", async () => {
    const s = setup({ servers: 1 })
    const a1 = s.local.addAgent("a1", "Alpha")
    const b1 = s.servers[0]!.addAgent("b1", "Beta")
    await s.links.sync()
    const group = await s.groups.create("voxloom", { name: "Heal", agents: [a1] })
    s.servers[0]!.failures.putGroupLink = Array.from({ length: 12 }, () => new Error("x"))
    await expect(s.groups.addAgents("voxloom", group.groupId, [b1])).rejects.toBeDefined()
    // The member was taken out again, but suppose the app was closed in between: the home lists the Agent and the engine holds nothing.
    s.servers[0]!.failures.putGroupLink = []
    s.local.addAgent("zz", "x")
    const ref = await s.local.attestGroupAgent({ ownerAccountId: "acct-local", agentId: "a1" }).catch(() => null)
    void ref
    const view = await s.groups.get("voxloom", group.groupId)
    expect(view.members.some((m) => m.kind === "agent" && m.name === "Beta")).toBe(false)
    s.servers[0]!.holds.set(group.groupId, { homeEngineId: s.local.engineId, token: "stale" })
    await s.links.heal()
    expect(s.servers[0]!.holds.has(group.groupId)).toBe(false) // no Agent of that engine is in the group: the link is removed
  })

  test("removing a server: its Agents leave the groups homed elsewhere, its group links go, and the person link follows", async () => {
    const s = setup({ servers: 1 })
    const a1 = s.local.addAgent("a1", "Alpha")
    const b1 = s.servers[0]!.addAgent("b1", "Beta")
    await s.links.sync()
    const group = await s.groups.create("voxloom", { name: "Leaving", agents: [a1, b1] })
    expect(s.servers[0]!.holds.has(group.groupId)).toBe(true)
    const notes = await s.links.removing("srv-1")
    expect(notes).toEqual([])
    expect(s.local.log).toContain("removeGroupAgent:b1")
    expect(s.servers[0]!.holds.size).toBe(0)
    s.removed.add("srv-1")
    await s.links.sync({ force: true })
    expect(s.local.signed.size).toBe(0)
    expect((await s.groups.get("voxloom", group.groupId)).members.some((m) => m.kind === "agent" && m.name === "Beta")).toBe(false)
  })

  test("a server that was offline cannot be cleaned: the note says what stays and how to fix it", async () => {
    const s = setup({ servers: 1 })
    s.up.set("srv-1", false)
    const never = await s.links.removing("srv-1")
    expect(never[0]).toContain("stay in the groups they joined until you remove them in Members")
    // One that was connected once is cleaned from the home's side; what is left on it is said.
    const t = setup({ servers: 1 })
    await t.links.sync()
    t.up.set("srv-1", false)
    const notes = await t.links.removing("srv-1")
    expect(notes[0]).toContain("the group links on it were left there")
    await flush()
  })
})
