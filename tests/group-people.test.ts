import type { AgentTarget } from "../src/shared/ipc.ts"
import { describe, expect, test } from "bun:test"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { GroupPeople } from "../src/main/group-people.ts"
import { INVITATION_REFUSALS, NO_PUBLIC_ORIGIN } from "../src/shared/group-people.ts"

const CODE = "vxgi1_SECRETSECRETSECRET0123456789abcdef"
const ME = "acct-me"
const BOB = "acct-bob"
const G = "G0000000000000000000000001"

function setup(options: { capable?: boolean; fail?: Record<string, AgentApiError>; confirm?: boolean } = {}) {
  const calls: Array<{ name: string; args: unknown[] }> = []
  const written: string[] = []
  let clipboardText = CODE
  const fail = options.fail ?? {}
  const rec = (name: string, result: unknown) => async (...args: unknown[]) => { calls.push({ name, args }); if (fail[name] !== undefined) throw fail[name]; return result }
  const group = {
    groupId: G, name: "Team", members: [
      { ref: { kind: "human", accountId: ME }, displayName: "Me", role: "admin", handle: "me" },
      { ref: { kind: "human", accountId: BOB }, displayName: "Bob", role: "member", handle: "bob" },
      { ref: { kind: "agent", ownerAccountId: ME, agentId: "a1" }, displayName: "Mine", role: "member", handle: "mine" },
      { ref: { kind: "agent", ownerAccountId: BOB, agentId: "b1" }, displayName: "Bobs", role: "member", handle: "bobs" },
    ],
    presence: { source: "home", engines: [], owners: [{ unit: "owner", accountId: BOB, state: "away", since: 1 }, { unit: "owner", accountId: ME, state: "online", since: 1 }] },
  }
  const backend = {
    createGroupInvitation: rec("createGroupInvitation", { invitationId: "inv1", code: CODE, expiresAt: 5 }),
    groupInvitations: rec("groupInvitations", [{ invitationId: "inv1", invitedBy: { kind: "human", accountId: ME }, expiresAt: 5, state: "open", expired: false, createdSeq: 1 }]),
    revokeGroupInvitation: rec("revokeGroupInvitation", undefined),
    previewGroupInvitation: rec("previewGroupInvitation", { group: { groupId: G, name: "Team", routing: { policy: "mention_only" }, memory: "may_be_learnt", history: "from_join", files: { maxFileBytes: 1, quotaBytes: 2, retention: "forever" }, peopleCount: 2, agentCount: 2 }, invitedBy: { displayName: "Alice", handle: "alice", engineId: "E-SECRET", engineFingerprint: "aabbccddeeff00112233" }, home: { engineId: "E-SECRET", publicKey: "PK-SECRET", engineFingerprint: "aabbccddeeff00112233" }, people: [], expiresAt: 9, invitation: { invitationId: "inv1", groupId: G }, address: { origin: "https://secret.example:1", certPin: "PIN-SECRET" }, you: { accountId: ME, displayName: "Me" }, alreadyMember: false, standing: "Your Agents run on your own model." }),
    acceptGroupInvitation: rec("acceptGroupInvitation", { groupId: G, joinSeq: 4, history: "from_join", home: {} }),
    declineGroupInvitation: rec("declineGroupInvitation", undefined),
    agents: async () => [{ ref: `${ME}/a1`, ownerAccountId: ME, agentId: "a1", name: "Mine", kind: "local", enabled: true, access: "owner" }, { ref: "x", ownerAccountId: BOB, agentId: "z", name: "NotMine", kind: "local", enabled: true, access: "owner" }],
    setGroupRole: rec("setGroupRole", group),
    removeGroupPerson: rec("removeGroupPerson", { group, removed: { accountId: BOB, displayName: "Bob", agents: [], historyRecalled: false, replicatedThrough: 3, note: "Nothing can be recalled." } }),
    leaveGroup: rec("leaveGroup", { state: "pending", eventId: "e" }),
    addMyGroupAgents: rec("addMyGroupAgents", { state: "added", group }),
    groupAgentControls: rec("groupAgentControls", { controls: { reply: "automatic", muted: false, dailyRuns: 100, dailyRunsFromOthers: 40, files: "images_only" }, defaults: { reply: "automatic", muted: false, dailyRuns: 100, dailyRunsFromOthers: 40, files: "images_only" }, usedToday: { runs: 3, runsFromOthers: 1 } }),
    setGroupAgentControls: rec("setGroupAgentControls", {}),
    groupAgentDrafts: rec("groupAgentDrafts", [{ grantSeq: 7, text: "hello", createdAt: 1 }]),
    decideGroupDraft: rec("decideGroupDraft", { grantSeq: 7, state: "approved" }),
  }
  const registry = { has: () => true, get: () => ({ kind: "voxloom" }) as never, features: async () => ({ groupInvitations: options.capable !== false }) as never, call: async (_b: string, fn: (b: never) => Promise<unknown>) => fn(backend as never) }
  const groups = { routeHome: async () => "voxloom", routeRead: async () => "voxloom", routeOwner: () => "voxloom", memberSources: async (_bot: string, agents: AgentTarget[]) => agents.map(agent => ({ bot: "voxloom", agent, expectedKind: "local" as const })), groupRaw: async () => group as never }
  const links = { machines: () => [{ botId: "voxloom", name: "VoxLoom", local: true }], ready: () => true, nameOf: () => "this computer", ownAccounts: () => [ME], isLocal: () => true }
  let n = 0
  const confirms: string[] = []
  const service = new GroupPeople({
    registry: registry as never, groups: groups as never, links: links as never, localBotId: "voxloom",
    clipboard: { readText: async () => clipboardText, writeText: (t: string) => { written.push(t) } },
    confirm: options.confirm === false ? {} : { removePerson: async (i) => { confirms.push(`remove:${i.person}:${i.note}`); return true }, leaveGroup: async (i) => { confirms.push(`leave:${i.group}`); return true } },
    newHandle: () => `handle${++n}xxxxxxxx`,
  })
  return { service, calls, written, setClipboard: (t: string) => { clipboardText = t }, confirms }
}

describe("invitations", () => {
  test("the code never reaches the page: a handle and a fingerprint, main copies", async () => {
    const { service, written } = setup()
    const out = await service.invite("voxloom", G, { expiresInDays: 3 })
    expect(JSON.stringify(out)).not.toContain("SECRET")
    expect(out.status).toBe("ready")
    if (out.status !== "ready") return
    expect(out.fingerprint).toMatch(/^[0-9a-f]{4}(:[0-9a-f]{4}){3}$/u)
    await service.copyInvite(out.handle)
    expect(written).toEqual([CODE])
    service.discard(out.handle)
    await expect(service.copyInvite(out.handle)).rejects.toThrow(/no longer held/u)
  })
  test("a home without a public origin explains exactly what to turn on", async () => {
    const { service } = setup({ fail: { createGroupInvitation: new AgentApiError("unavailable", "x", 0, "no_public_origin") } })
    const out = await service.invite("voxloom", G, {})
    expect(out).toEqual({ status: "no_public_origin", reason: NO_PUBLIC_ORIGIN })
    expect(NO_PUBLIC_ORIGIN).toContain("Share Agents over A2A")
  })
  test("the list marks mine and the expiry, revoke answers the list", async () => {
    const { service, calls } = setup()
    const view = await service.invitations("voxloom", G)
    expect(view.invitations[0]).toMatchObject({ invitationId: "inv1", byYou: true, state: "expired" }) // expiresAt 5 is long past
    await service.revoke("voxloom", G, "inv1")
    expect(calls.some((c) => c.name === "revokeGroupInvitation")).toBe(true)
  })
  test("an engine without the capability says so", async () => {
    const { service } = setup({ capable: false })
    await expect(service.invite("voxloom", G, {})).rejects.toThrow(/too old/u)
    expect((await service.invitations("voxloom", G)).supported).toBe(false)
  })
})

describe("joining", () => {
  test("previews from the clipboard on a press, projects only names, joins with my Agent", async () => {
    const { service, calls } = setup()
    const out = await service.preview({ mode: "clipboard" })
    expect(out.status).toBe("ready")
    if (out.status !== "ready") return
    const text = JSON.stringify(out)
    for (const secret of ["E-SECRET", "PK-SECRET", "PIN-SECRET", "secret.example", CODE]) expect(text).not.toContain(secret)
    expect(out.preview.invitedBy).toEqual({ name: "Alice", handle: "alice", fingerprint: "aabb:ccdd:eeff:0011" })
    expect(out.preview.engines[0]!.myAgents.map((a) => a.agent.agentId)).toEqual(["a1"]) // not Bob's
    const joined = await service.accept(out.preview.handle, { botId: "voxloom", agents: [{ ownerAccountId: ME, agentId: "a1" }], asHumanOnly: false })
    expect(joined).toEqual({ groupId: G, botId: "voxloom", history: "from_join" })
    expect(calls.find((c) => c.name === "acceptGroupInvitation")!.args[0]).toMatchObject({ code: CODE, agents: [{ agentId: "a1" }] })
    await expect(service.accept(out.preview.handle, { botId: "voxloom", agents: [], asHumanOnly: true })).rejects.toThrow(/no longer held/u)
  })
  test("another person's Agent and an empty choice are refused before the engine is asked", async () => {
    const { service, calls } = setup()
    const out = await service.preview({ mode: "text", code: CODE })
    if (out.status !== "ready") throw new Error("x")
    await expect(service.accept(out.preview.handle, { botId: "voxloom", agents: [{ ownerAccountId: BOB, agentId: "z" }], asHumanOnly: false })).rejects.toThrow(/not yours/u)
    await expect(service.accept(out.preview.handle, { botId: "voxloom", agents: [], asHumanOnly: false })).rejects.toThrow(/Choose at least one/u)
    expect(calls.some((c) => c.name === "acceptGroupInvitation")).toBe(false)
  })
  test("just me, and decline", async () => {
    const { service, calls } = setup()
    const out = await service.preview({ mode: "text", code: CODE })
    if (out.status !== "ready") throw new Error("x")
    await service.decline(out.preview.handle)
    expect(calls.some((c) => c.name === "declineGroupInvitation")).toBe(true)
    const again = await service.preview({ mode: "text", code: CODE })
    if (again.status !== "ready") throw new Error("x")
    await service.accept(again.preview.handle, { botId: "voxloom", agents: [], asHumanOnly: true })
    expect(calls.filter((c) => c.name === "acceptGroupInvitation").at(-1)!.args[0]).toMatchObject({ agents: [], asHumanOnly: true })
  })
  test("an empty clipboard and a damaged code are said in words", async () => {
    const { service, setClipboard } = setup()
    setClipboard("")
    expect(await service.preview({ mode: "clipboard" })).toMatchObject({ status: "empty" })
    await expect(service.preview({ mode: "text", code: "nonsense" })).rejects.toThrow(/damaged/u)
  })
  for (const reason of ["invitation_expired", "invitation_used", "invitation_revoked", "invitation_locked", "invitation_invalid", "not_owner", "home_unreachable"]) {
    test(`refusal ${reason} is in words`, async () => {
      const { service } = setup({ fail: { previewGroupInvitation: new AgentApiError("not_granted", "raw engine text", 403, reason) } })
      await expect(service.preview({ mode: "text", code: CODE })).rejects.toThrow(INVITATION_REFUSALS[reason]!)
    })
  }
})

describe("people, controls, drafts", () => {
  test("people grouped by person with opaque handles, presence and (you); no account id leaks", async () => {
    const { service } = setup()
    const people = await service.people("voxloom", G)
    expect(people.map((p) => [p.name, p.role, p.you, p.presence, p.agents.map((a) => a.name)])).toEqual([["Me", "admin", true, "online", ["Mine"]], ["Bob", "member", false, "away", ["Bobs"]]])
    expect(JSON.stringify(people.map((p) => p.handle))).not.toContain("acct-")
  })
  test("role change and removal go to the home; removal needs the native confirmation", async () => {
    const { service, calls, confirms } = setup()
    const bob = (await service.people("voxloom", G))[1]!
    await service.setRole("voxloom", G, bob.handle, "admin")
    expect(calls.find((c) => c.name === "setGroupRole")!.args).toEqual([G, BOB, "admin"])
    const removed = await service.removePerson("voxloom", G, bob.handle)
    expect(removed.note).toBe("Nothing can be recalled.")
    expect(confirms[0]).toContain("remove:Bob:")
    await expect(service.setRole("voxloom", G, "pnotapersonxxxxxxx", "member")).rejects.toThrow(/not in the group/u)
  })
  test("removal and leaving without a confirmation do nothing", async () => {
    const { service, calls } = setup({ confirm: false })
    const bob = (await service.people("voxloom", G))[1]!
    await expect(service.removePerson("voxloom", G, bob.handle)).rejects.toThrow(/not confirmed/u)
    await expect(service.leave("voxloom", G)).rejects.toThrow(/not confirmed/u)
    expect(calls.some((c) => c.name === "removeGroupPerson" || c.name === "leaveGroup")).toBe(false)
  })
  test("placement_elsewhere is explained", async () => {
    const { service } = setup({ fail: { setGroupRole: new AgentApiError("unavailable", "x", 0, "placement_elsewhere") } })
    const bob = (await service.people("voxloom", G))[1]!
    await expect(service.setRole("voxloom", G, bob.handle, "admin")).rejects.toThrow(/member copy/u)
  })
  test("leave, add my Agents", async () => {
    const { service } = setup()
    expect(await service.leave("voxloom", G)).toEqual({ state: "pending" })
    expect((await service.addMyAgents("voxloom", G, [{ ownerAccountId: ME, agentId: "a1" }])).state).toBe("added")
  })
  test("controls: read with defaults and usage, set all five", async () => {
    const { service, calls } = setup()
    const agent = { ownerAccountId: ME, agentId: "a1" }
    const state = await service.controls("voxloom", G, agent)
    expect(state.defaults).toMatchObject({ dailyRuns: 100, dailyRunsFromOthers: 40, files: "images_only" })
    expect(state.usedToday).toEqual({ runs: 3, runsFromOthers: 1 })
    await service.setControls("voxloom", G, agent, { reply: "ask_me", muted: true, dailyRuns: 5, dailyRunsFromOthers: null, files: "none" })
    expect(calls.find((c) => c.name === "setGroupAgentControls")!.args[2]).toEqual({ reply: "ask_me", muted: true, dailyRuns: 5, dailyRunsFromOthers: null, files: "none" })
  })
  test("drafts: listed bounded, decided", async () => {
    const { service } = setup()
    const agent = { ownerAccountId: ME, agentId: "a1" }
    expect(await service.drafts("voxloom", G, agent)).toEqual([{ agent, grantSeq: 7, text: "hello", createdAt: 1 }])
    expect(await service.decideDraft("voxloom", G, agent, 7, "approve")).toEqual({ state: "approved" })
  })
})

describe("held drafts per group", () => {
  test("counts the drafts the engine reports as waiting on each group; groups without any are absent", async () => {
    const { service } = setup()
    const withDraft = { groupId: "G0000000000000000000000002", botId: "voxloom", waiting: [{ kind: "draft", grantSeq: 1 }, { kind: "approval", grantSeq: 2 }] }
    const without = { groupId: "G0000000000000000000000003", botId: "voxloom", waiting: [{ kind: "approval", grantSeq: 1 }] }
    const people = new (service.constructor as new (o: unknown) => typeof service)({
      registry: { features: async () => ({ groupInvitations: true }), call: async () => undefined }, links: {}, clipboard: { readText: async () => "" }, localBotId: "voxloom",
      groups: { list: async () => [withDraft, without], groupRaw: async (_b: string, id: string) => (id === withDraft.groupId ? withDraft : without) },
    })
    expect(await people.heldDrafts()).toEqual({ [withDraft.groupId]: 1 })
  })
})
