// Qoder Cloud Agents as group members: which connection is which ref and whether it can join (pure), what the owner is asked before a group
// transcript leaves for Qoder, the projection of a QCA member and of a turn's detail, and the IPC surface.
import { describe, expect, test } from "bun:test"
import { BackendRegistry } from "../src/main/backends.ts"
import { GroupsService } from "../src/main/groups.ts"
import { qcaGroupTargets, REGISTERED_FRESH_MS, type QcaGroupFacts } from "../src/main/qca-group.ts"
import { groupTurnOf, reviewText } from "../src/main/qca-review.ts"
import { toGroupDetailView, toGroupEventView } from "../src/main/project.ts"
import type { BotRecord } from "../src/main/settings.ts"
import { QCA_REASONS } from "../src/shared/groups.ts"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers } from "../src/shared/ipc.ts"
import { FakeBot, FakeGroupsBackend, groupIdOf, OWNER } from "./fakes.ts"
const AT = { botId: "voxloom", place: { homeBotId: "voxloom", homeName: "This computer", viaHome: true, away: false, reason: null, since: null, legacy: false } } as const

const card = (id: string) => `https://api.qoder.com/api/v1/forward/templates/tmpl_${id}/a2a/agent-card.json?identity_id=idn_${id}`
const managed: BotRecord = { id: "a2a-1", name: "Qoder helper", managedQca: true, agentUrl: card("one") }
const plain: BotRecord = { id: "a2a-2", name: "Qoder plain", agentUrl: card("two") }
const peer: BotRecord = { id: "a2a-3", name: "Peer", agentUrl: "https://peer.example/a2a" }
const NOW = 1_000_000
const facts = (extra: Partial<QcaGroupFacts> = {}): QcaGroupFacts => ({
  bots: [managed, plain, peer], engineReady: true, ownAccount: OWNER, now: NOW,
  worker: { running: true, capable: true, registeredAt: new Map([[managed.id, NOW - 1_000]]) }, ...extra,
})
const stateOf = (f: QcaGroupFacts, id = managed.id): string | undefined => qcaGroupTargets(f).find((t) => t.botId === id)?.state

describe("which connection is which ref, and whether it can join", () => {
  test("a registered, managed connection is the engine's (account, bot id) ref; only Qoder connections are listed (a peer is not one)", () => {
    const rows = qcaGroupTargets(facts())
    expect(rows.map((r) => r.botId)).toEqual(["a2a-1", "a2a-2"])
    expect(rows[0]).toEqual({ botId: "a2a-1", name: "Qoder helper", state: "ready", agent: { ownerAccountId: OWNER, agentId: "a2a-1" } })
    // The ref is exactly what QcaOutboundWorker registers (agentId: bot.id) under the engine's signed-in account.
    expect(rows[1]).toMatchObject({ state: "not_managed", agent: null })
  })
  test("each missing piece is its own state, in the order a person can fix them", () => {
    expect(stateOf(facts({ worker: null }))).toBe("worker_not_running")
    expect(stateOf(facts({ worker: { running: false, capable: true, registeredAt: new Map() } }))).toBe("worker_not_running")
    expect(stateOf(facts({ engineReady: false }))).toBe("engine_not_ready")
    expect(stateOf(facts({ ownAccount: null }))).toBe("engine_not_ready")
    expect(stateOf(facts({ worker: { running: true, capable: null, registeredAt: new Map() } }))).toBe("engine_not_ready")
    expect(stateOf(facts({ worker: { running: true, capable: false, registeredAt: new Map() } }))).toBe("engine_too_old")
    expect(stateOf(facts({ worker: { running: true, capable: true, registeredAt: new Map() } }))).toBe("not_registered")
    expect(stateOf(facts({ worker: { running: true, capable: true, registeredAt: new Map([[managed.id, NOW - REGISTERED_FRESH_MS - 1]]) } }))).toBe("not_registered")
    expect(stateOf(facts({ worker: { running: true, capable: true, registeredAt: new Map([[managed.id, NOW - REGISTERED_FRESH_MS]]) } }))).toBe("ready")
    expect(stateOf(facts({ worker: null }), plain.id)).toBe("not_managed")
  })
  test("a bad address in the settings is skipped, not thrown; every state has a reason in words", () => {
    expect(qcaGroupTargets(facts({ bots: [{ id: "x", name: "x", agentUrl: "not a url" }] }))).toEqual([])
    for (const reason of Object.values(QCA_REASONS)) expect(reason.length).toBeGreaterThan(20)
  })
})

describe("what the owner is asked before a group's messages leave for Qoder", () => {
  const GROUP = `You are "Qoder helper", a member of the group chat "Release crew". Members: You (person), Builder (Agent), Qoder helper (Agent, you).\nBelow is the recent transcript, oldest first.\n--- transcript ---\n#4 You: @Qoder helper summarise\n--- end of transcript ---`
  const target = { agentId: managed.id, cardUrl: managed.agentUrl, name: managed.name, region: "global" as const, templateId: "t", identityId: "i" }
  test("the engine's own opening line of a turn is recognised, with a group name that has quotes in it", () => {
    expect(groupTurnOf(GROUP)).toBe("Release crew")
    expect(groupTurnOf(GROUP.replace("Release crew", 'The "big" one'))).toBe('The "big" one')
    expect(groupTurnOf("hello")).toBeNull()
    expect(groupTurnOf('You are "x", a member of the team "y". Members: z')).toBeNull()
  })
  test("a group delivery says the group's transcript, including what others wrote, goes to Qoder, and that allowing is standing", () => {
    const text = reviewText({ message: GROUP, target, operation: "start" })
    expect(text.group).toBe("Release crew")
    expect(text.title).toContain("Send this group's messages to Qoder?")
    expect(text.detail).toContain("including what the other members wrote")
    expect(text.detail).toContain("from then on, a mention of any Qoder Agent in any group is sent without asking again")
    expect(text.detail).toContain(GROUP)
    expect(text.detail).not.toContain("本机助手可向 QCA 连接发消息")
  })
  test("any other delivery keeps the earlier wording (an Agent's call to a Qoder Agent)", () => {
    const text = reviewText({ message: "hello", target, operation: "start" })
    expect(text).toMatchObject({ group: null, title: "授权 QCA ↔ VoxLoom 双向协作？", button: "授权协作" })
    expect(text.detail).toContain("本次待发消息：\nhello")
  })
})

describe("projection of a Qoder member and of a turn's detail", () => {
  const raw = (members: unknown[]) => ({ groupId: groupIdOf(1), name: "x", routing: { policy: "mention_only" }, memberCount: 3, agentCount: 2, headSeq: 3, createdAt: 1, lastActivityAt: 1, lastMessage: null, readSeq: 0, unread: 0, settings: { chain: { maxRuns: 12, maxRunsPerAgent: 3 } }, members, activeTurns: [] }) as never
  test("agentKind qca crosses as a flag on an Agent member only", () => {
    const view = toGroupDetailView(raw([
      { ref: { kind: "human", accountId: OWNER }, handle: "You", displayName: "You", role: "admin", via: [], own: true, joinedSeq: 1 },
      { ref: { kind: "agent", ownerAccountId: OWNER, agentId: "a2a-1" }, agentKind: "qca", handle: "Qoder", displayName: "Qoder", role: "member", via: [], own: false, joinedSeq: 2 },
      { ref: { kind: "agent", ownerAccountId: OWNER, agentId: "a1" }, handle: "Builder", displayName: "Builder", role: "member", via: [], own: false, joinedSeq: 3 },
      { ref: { kind: "human", accountId: OWNER }, agentKind: "qca", handle: "x", displayName: "x", role: "member", via: [], own: false, joinedSeq: 4 },
    ]), OWNER, AT)!
    expect(view.members.map((m) => (m.kind === "agent" ? m.agentKind ?? "local" : m.kind))).toEqual(["you", "qca", "local", "you"])
    expect(view.members[3]).not.toHaveProperty("agentKind")
  })
})

describe("the IPC surface and the service", () => {
  test("groups.qcaTargets takes nothing and is served to the chat window only", () => {
    expect(CHANNEL_SURFACES[CHANNELS.groupsQcaTargets]).toEqual(["main"])
    expect(parsers[CHANNELS.groupsQcaTargets](undefined)).toBeUndefined()
    expect(() => parsers[CHANNELS.groupsQcaTargets]({ botId: "x" })).toThrow(IpcValidationError)
  })
  test("a Qoder ref is added like an Agent of the signed-in account; another account's ref is still refused before the engine", async () => {
    const backend = new FakeGroupsBackend()
    backend.addAgent("a2a-1", "Qoder helper")
    const groups = new GroupsService({ registry: new BackendRegistry([new FakeBot("voxloom", backend)]), ownAccount: () => OWNER, engines: () => [{ botId: "voxloom", generation: "g" }] })
    const created = await groups.create("voxloom", { name: "Crew", agents: [{ ownerAccountId: OWNER, agentId: "a2a-1" }] })
    expect(created.agentCount).toBe(1)
    await expect(groups.addAgents("voxloom", created.groupId, [{ ownerAccountId: "someone", agentId: "a2a-1" }])).rejects.toMatchObject({ code: "not_granted" })
  })
  test("turn.ended keeps the engine's detail (one bounded line) next to its reason", () => {
    const view = toGroupEventView({ groupId: groupIdOf(1), seq: 9, eventId: "evt-9", author: { kind: "system" }, at: 1, type: "turn.ended", body: { agent: { ownerAccountId: OWNER, agentId: "a2a-1" }, outcome: "unavailable", chainId: "c", grantSeq: 4, triggerSeq: 3, reason: "qca_offline", detail: "This Qoder Cloud Agent is online at Qoder only while its owner's Flybots is connected." } } as never, OWNER)
    expect(view).toMatchObject({ type: "turn.ended", reason: "qca_offline", detail: expect.stringContaining("only while its owner's Flybots") })
  })
})
