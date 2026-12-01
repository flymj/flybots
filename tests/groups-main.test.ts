// The main-process side of group chat against a scripted engine (tests/fakes.ts FakeGroupsBackend): the calls, what the projection lets
// through, the live subscription (open, resume, close, engine restart, bot removal) and the refusals in the app's own words.
import { describe, expect, test } from "bun:test"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { GroupsService, type GroupSink } from "../src/main/groups.ts"
import { toGroupDetailView, toGroupEventView, toGroupLiveView, toGroupSummaryView } from "../src/main/project.ts"
import { GROUP_LIMITS, NO_GROUPS, NOT_VOXLOOM_GROUPS, type GroupStreamView } from "../src/shared/groups.ts"
import { EVENT_GROUP } from "../src/shared/ipc.ts"
import { sleep, waitFor } from "./helpers.ts"
import { FakeA2aBackend, FakeBackend, FakeBot, FakeGroupsBackend, groupIdOf, OWNER } from "./fakes.ts"
const AT = { botId: "voxloom", place: { homeBotId: "voxloom", homeName: "This computer", viaHome: true, away: false, reason: null, since: null, legacy: false } } as const

function setup(options: { generation?: () => string | null } = {}) {
  const backend = new FakeGroupsBackend()
  const bot = new FakeBot("voxloom", backend)
  const registry = new BackendRegistry([bot])
  const groups = new GroupsService({ registry, ownAccount: () => OWNER, engines: () => [{ botId: "voxloom", generation: options.generation === undefined ? "gen-1" : options.generation() }], backoffMs: () => 5, historyTimeoutMs: 2_000 })
  const received: GroupStreamView[] = []
  const sink: GroupSink = { send: (channel, message) => { if (channel === EVENT_GROUP) received.push(message); return true } }
  const events = (): string[] => received.flatMap((m) => (m.type === "event" ? [`${m.event.seq}:${m.event.type}`] : []))
  const states = (): string[] => received.flatMap((m) => (m.type === "state" ? [m.state] : []))
  return { backend, bot, registry, groups, sink, received, events, states }
}
const both = [{ ownerAccountId: OWNER, agentId: "a1" }, { ownerAccountId: OWNER, agentId: "a2" }]

describe("groups service: calls and projection", () => {
  test("create, list and get answer projected views: the owner is you, no account id of a person, no raw fields", async () => {
    const { groups } = setup()
    const created = await groups.create("voxloom", { name: "  Release crew  ", agents: both })
    expect(created).toMatchObject({ name: "Release crew", routing: { policy: "mention_only" }, agentCount: 2, memberCount: 3 })
    expect(created.members.map((m) => m.kind)).toEqual(["you", "agent", "agent"])
    const you = created.members[0]!
    expect(you).toMatchObject({ kind: "you", role: "admin", via: both })
    expect(JSON.stringify(created)).not.toMatch(/"accountId"|token|origin|sig/u)
    const listed = await groups.list()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ groupId: created.groupId, name: "Release crew", unread: 0 })
    expect(Object.keys(listed[0]!).sort()).toEqual(["agentCount", "botId", "groupId", "headSeq", "lastActivityAt", "lastMessage", "memberCount", "name", "place", "readSeq", "routing", "unread"])
    expect((await groups.get("voxloom", created.groupId)).members).toHaveLength(3)
  })

  test("only the owner's own Agents are added: another account's Agent is refused before the engine is asked", async () => {
    const { groups, backend } = setup()
    const before = backend.calls.length
    await expect(groups.create("voxloom", { name: "x", agents: [{ ownerAccountId: "someone-else", agentId: "a1" }] })).rejects.toMatchObject({ code: "not_granted", message: expect.stringContaining("Only its owner can add this Agent") })
    expect(backend.calls.slice(before).includes("createGroup")).toBe(false)
  })

  test("an imported A2A Agent of the owner is added, and projected with its kind; an engine without the capability is refused in words naming the machine", async () => {
    const { groups, backend } = setup()
    backend.addAgent("imp", "Imported", { kind: "a2a", serviceProfile: "a2a" })
    const created = await groups.create("voxloom", { name: "x", agents: [{ ownerAccountId: OWNER, agentId: "imp" }] })
    expect(created.members.find((member) => member.kind === "agent")).toMatchObject({ name: "Imported", agentKind: "a2a" })
    expect(created.a2aMembers).toBe(true)
    backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, groupA2aMembers: false } }
    await expect(groups.addAgents("voxloom", created.groupId, [{ ownerAccountId: OWNER, agentId: "imp" }])).rejects.toMatchObject({ code: "unsupported", message: expect.stringContaining("too old") })
  })

  test("agentKind is projected only as a kind the SDK knows", () => {
    const view = (agentKind: unknown) => toGroupDetailView({ groupId: groupIdOf(1), name: "g", members: [{ ref: { kind: "agent", ownerAccountId: OWNER, agentId: "a1" }, handle: "a", displayName: "A", role: "member", via: [], own: false, joinedSeq: 1, agentKind }], settings: {}, routing: { policy: "mention_only" } } as never, OWNER, AT)
    expect(view("a2a")?.members[0]).toMatchObject({ agentKind: "a2a" })
    expect(view("qca")?.members[0]).toMatchObject({ agentKind: "qca" })
    expect(view("something-new")?.members[0]).not.toHaveProperty("agentKind")
    expect(view(undefined)?.members[0]).not.toHaveProperty("agentKind")
  })

  test("a bot without the capability, and a bot that is not a VoxLoom, answer unsupported in the app's words", async () => {
    const { groups, backend } = setup()
    backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, groups: false } }
    await expect(groups.list()).rejects.toMatchObject({ code: "unsupported", message: NO_GROUPS })
    const a2a = new FakeBot("peer", new FakeA2aBackend())
    ;(a2a as { kind: string }).kind = "a2a"
    const registry = new BackendRegistry([a2a])
    const service = new GroupsService({ registry, ownAccount: () => null, engines: () => [] })
    await expect(service.list()).rejects.toMatchObject({ code: "unsupported", message: NOT_VOXLOOM_GROUPS })
    // A VoxLoom whose SDK object has no group methods says the same, not "undefined is not a function".
    const bare = new BackendRegistry([new FakeBot("voxloom", Object.assign(new FakeBackend(), { metaValue: { backend: "agent-api", product: "voxloom", version: "1", api: {}, capabilities: { groups: true } } }))])
    await expect(new GroupsService({ registry: bare, ownAccount: () => null, engines: () => [{ botId: "voxloom", generation: "g" }] }).list()).rejects.toMatchObject({ code: "unsupported", message: NO_GROUPS })
  })

  test("post: the mentions are checked against the current members; a stale ref never reaches the engine; the same eventId is idempotent", async () => {
    const { groups, backend } = setup()
    const group = await groups.create("voxloom", { name: "G", agents: [both[0]!] })
    await expect(groups.post("voxloom", group.groupId, { eventId: "evt-00000001", text: "hi @Reviewer", mentions: [both[1]!] })).rejects.toMatchObject({ code: "invalid_request", message: "That Agent is not in this group." })
    expect(backend.posts).toHaveLength(0)
    const first = await groups.post("voxloom", group.groupId, { eventId: "evt-00000002", text: "hello @Builder", mentions: [both[0]!] })
    expect(first).toMatchObject({ replayed: false, event: { type: "message.posted", author: { kind: "you" }, mentions: [both[0]!] } })
    expect(backend.posts[0]).toMatchObject({ mentions: [both[0]!] })
    const again = await groups.post("voxloom", group.groupId, { eventId: "evt-00000002", text: "hello @Builder", mentions: [both[0]!] })
    expect(again.replayed).toBe(true)
    expect(again.event.seq).toBe(first.event.seq)
  })

  test("read advances the marker; delete ends the group", async () => {
    const { groups } = setup()
    const group = await groups.create("voxloom", { name: "G", agents: [both[0]!] })
    await groups.post("voxloom", group.groupId, { eventId: "evt-00000003", text: "hello @Builder", mentions: [] })
    expect(await groups.read("voxloom", group.groupId, 99)).toEqual({ readSeq: expect.any(Number), unread: 0 })
    await groups.delete("voxloom", group.groupId)
    expect(await groups.list()).toEqual([])
    await expect(groups.get("voxloom", group.groupId)).rejects.toMatchObject({ code: "not_found" })
  })

  test("history pages are exact: before, after and the newest, bounded, and say whether there is more", async () => {
    const { groups, backend } = setup()
    const group = await groups.create("voxloom", { name: "G", agents: [both[0]!] }) // seq 1..2 (created, joined)
    for (let i = 0; i < 6; i++) await groups.post("voxloom", group.groupId, { eventId: `evt-0000010${i}`, text: `m${i}`, mentions: [] }) // seq 3..8
    const newest = await groups.history("voxloom", group.groupId, { limit: 3 })
    expect(newest.events.map((e) => e.seq)).toEqual([6, 7, 8])
    expect(newest).toMatchObject({ headSeq: 8, hasEarlier: true })
    const before = await groups.history("voxloom", group.groupId, { before: 6, limit: 10 })
    expect(before.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5])
    expect(before.hasEarlier).toBe(false)
    const after = await groups.history("voxloom", group.groupId, { after: 5, limit: 2 })
    expect(after.events.map((e) => e.seq)).toEqual([6, 7])
    expect((await groups.history("voxloom", group.groupId, { after: 8 })).events).toEqual([])
    // Nothing is left open on the engine side by a history read.
    expect(backend.streamAfters.length).toBeGreaterThan(0)
  })
})

describe("groups service: the live subscription", () => {
  test("open replays the tail, then events arrive in order with live frames; closing stops them", async () => {
    const { groups, backend, sink, events, received, states } = setup()
    const group = await groups.create("voxloom", { name: "G", agents: both })
    await groups.openGroup("voxloom", group.groupId, sink)
    await waitFor(() => states().includes("live"), 3_000, "ready")
    expect(events().slice(0, 3)).toEqual(["1:group.created", "2:member.joined", "3:member.joined"])
    await groups.post("voxloom", group.groupId, { eventId: "evt-00000201", text: "@Builder go", mentions: [] })
    backend.live({ type: "turn.typing", groupId: group.groupId, agent: both[0]!, chainId: "c", grantSeq: 5 })
    backend.live({ type: "message.delta", groupId: group.groupId, agent: both[0]!, chainId: "c", grantSeq: 5, delta: "Wor" })
    backend.agentSays(group.groupId, "a1", "Working on it")
    await waitFor(() => events().includes("7:turn.ended"), 3_000, "the reply")
    expect(events().slice(3)).toEqual(["4:message.posted", "5:turn.granted", "6:message.posted", "7:turn.ended"])
    const live = received.flatMap((m) => (m.type === "live" ? [m.frame.type] : []))
    expect(live).toEqual(["turn.typing", "message.delta"])
    // Exactly the whitelist crosses.
    for (const message of received) expect(Object.keys(message).sort()).toEqual(message.type === "event" ? ["botId", "event", "groupId", "type"] : message.type === "live" ? ["botId", "frame", "groupId", "type"] : expect.arrayContaining(["botId", "groupId", "state", "type"]))
    expect(groups.open).toEqual([`voxloom/${group.groupId}`])
    groups.closeGroup("voxloom", group.groupId, sink)
    expect(groups.open).toEqual([])
    const count = received.length
    backend.agentSays(group.groupId, "a1", "late")
    await sleep(30)
    expect(received.length).toBe(count)
  })

  test("a broken stream backs off and resumes after the last seq it forwarded: no gap, no repeat", async () => {
    const { groups, backend, sink, events, states } = setup()
    const group = await groups.create("voxloom", { name: "G", agents: [both[0]!] })
    await groups.openGroup("voxloom", group.groupId, sink)
    await waitFor(() => events().length === 2, 3_000, "the tail")
    backend.breakStream()
    await waitFor(() => states().includes("reconnecting"), 3_000, "the reconnect")
    await groups.post("voxloom", group.groupId, { eventId: "evt-00000301", text: "after the break", mentions: [] })
    await waitFor(() => events().length === 3, 3_000, "the next event")
    expect(events()).toEqual(["1:group.created", "2:member.joined", "3:message.posted"])
    expect(backend.streamAfters.at(-1)).toBe(2)
    expect(states().at(-1)).toBe("live")
  })

  test("an unauthorized open refreshes the credential once and goes on", async () => {
    const { groups, backend, bot, sink, events } = setup()
    const group = await groups.create("voxloom", { name: "G", agents: [both[0]!] })
    backend.streamFailures.push(new AgentApiError("unauthorized", "no key", 401))
    await groups.openGroup("voxloom", group.groupId, sink)
    await waitFor(() => events().length === 2, 3_000, "events after the refresh")
    expect(bot.refreshes).toBeGreaterThanOrEqual(1)
  })

  test("a final refusal of the engine ends the stream with `gone`; a deleted group ends it with `deleted`", async () => {
    const { groups, sink, received } = setup()
    const ghost = groupIdOf(99)
    await expect(groups.openGroup("voxloom", ghost, sink)).rejects.toMatchObject({ code: "not_found" })
    const group = await groups.create("voxloom", { name: "G", agents: [both[0]!] })
    await groups.openGroup("voxloom", group.groupId, sink)
    await waitFor(() => received.length >= 3, 3_000, "the tail")
    await groups.delete("voxloom", group.groupId)
    await waitFor(() => received.some((m) => m.type === "state" && m.state === "closed"), 3_000, "closed")
    expect(received.at(-1)).toMatchObject({ type: "state", state: "closed", closed: "deleted" })
    expect(groups.open).toEqual([])
  })

  test("the engine going away pauses the stream, a new key resumes it from the cursor, a removed bot ends it", async () => {
    let generation: string | null = "gen-1"
    const { groups, backend, registry, sink, events, states } = setup({ generation: () => generation })
    const group = await groups.create("voxloom", { name: "G", agents: [both[0]!] })
    await groups.openGroup("voxloom", group.groupId, sink)
    await waitFor(() => events().length === 2, 3_000, "the tail")
    generation = null
    groups.reconcile()
    expect(states().at(-1)).toBe("reconnecting")
    const opened = backend.streamAfters.length
    generation = "gen-2"
    groups.reconcile()
    await waitFor(() => backend.streamAfters.length === opened + 1, 3_000, "the restart")
    expect(backend.streamAfters.at(-1)).toBe(2)
    await waitFor(() => states().at(-1) === "live", 3_000, "live again")
    registry.remove("voxloom")
    groups.reconcile()
    expect(states().at(-1)).toBe("closed")
    expect(groups.open).toEqual([])
  })

  test("detach (the window went) stops every stream of that window; a second window keeps its own", async () => {
    const { groups, sink, received } = setup()
    const other: GroupSink = { send: () => true }
    const group = await groups.create("voxloom", { name: "G", agents: [both[0]!] })
    await groups.openGroup("voxloom", group.groupId, sink)
    await groups.openGroup("voxloom", group.groupId, other)
    groups.detach(sink)
    expect(groups.open).toEqual([`voxloom/${group.groupId}`])
    groups.detach(other)
    expect(groups.open).toEqual([])
    expect(received.length).toBeGreaterThanOrEqual(0)
  })

  test("a sink that says it is gone is dropped, and with it the stream", async () => {
    const { groups } = setup()
    const group = await groups.create("voxloom", { name: "G", agents: [both[0]!] })
    await groups.openGroup("voxloom", group.groupId, { send: () => false })
    await waitFor(() => groups.open.length === 0, 3_000, "the stream to stop")
  })
})

describe("group projections whitelist and bound every field", () => {
  test("hostile engine data is cut, dropped or made `other`; nothing unknown passes", () => {
    const huge = "x".repeat(GROUP_LIMITS.message + 5_000)
    const event = toGroupEventView({ groupId: groupIdOf(1), seq: 5, eventId: "evt-0000001", at: 3, author: { kind: "agent", ownerAccountId: OWNER, agentId: "a1", token: "SECRET", origin: "http://x" }, type: "message.posted", body: { text: huge, mentions: [{ ownerAccountId: OWNER, agentId: "a2", extra: 1 }, { ownerAccountId: "bad id", agentId: "x" }], secret: "SECRET" } } as never, OWNER)
    expect(event).toMatchObject({ type: "message.posted", author: { kind: "agent", agent: { ownerAccountId: OWNER, agentId: "a1" } }, mentions: [{ ownerAccountId: OWNER, agentId: "a2" }] })
    expect((event as { text: string }).text).toHaveLength(GROUP_LIMITS.message)
    expect(JSON.stringify(event)).not.toMatch(/SECRET|origin|token/u)
    expect(toGroupEventView({ groupId: groupIdOf(1), seq: 6, eventId: "evt-0000002", at: 3, author: { kind: "system" }, type: "pin.added", body: {} } as never, OWNER)).toMatchObject({ type: "other", seq: 6 })
    expect(toGroupEventView({ seq: 0, eventId: "evt-0000003", type: "message.posted" } as never, OWNER)).toBeNull()
    expect(toGroupEventView({ seq: 2, eventId: "bad id!", type: "message.posted" } as never, OWNER)).toBeNull()
    // The ids the engine writes itself (a grant is named after the message and the Agent) are longer than a client's and use "/" and ":".
    expect(toGroupEventView({ groupId: groupIdOf(1), seq: 4, eventId: `grant-fb-0001-${OWNER}/a1:with-a-long-agent-id-${"x".repeat(40)}`, at: 1, author: { kind: "system" }, type: "turn.granted", body: { agent: { ownerAccountId: OWNER, agentId: "a1" }, upToSeq: 3, chainId: "c", triggerSeq: 3, reason: "mention" } } as never, OWNER)).toMatchObject({ type: "turn.granted", seq: 4, agent: { agentId: "a1" } })
    // A person other than the signed-in owner is `person`, without an id.
    expect(toGroupEventView({ groupId: groupIdOf(1), seq: 7, eventId: "evt-0000004", at: 1, author: { kind: "human", accountId: "stranger" }, type: "message.posted", body: { text: "hi", mentions: [] } } as never, OWNER)).toMatchObject({ author: { kind: "person" } })
    expect(toGroupLiveView({ type: "message.delta", groupId: groupIdOf(1), agent: { ownerAccountId: OWNER, agentId: "a1" }, grantSeq: 3, delta: "hi", chainId: "c" } as never, OWNER)).toEqual({ type: "message.delta", agent: { ownerAccountId: OWNER, agentId: "a1" }, grantSeq: 3, delta: "hi" })
    expect(toGroupLiveView({ type: "message.delta", agent: { ownerAccountId: OWNER, agentId: "a1" } } as never, OWNER)).toBeNull()
    expect(toGroupLiveView({ type: "future.frame", agent: { ownerAccountId: OWNER, agentId: "a1" }, grantSeq: 1 } as never, OWNER)).toBeNull()
  })

  test("summaries and details: bad ids are dropped, member and turn lists are bounded, names are one line", () => {
    expect(toGroupSummaryView({ groupId: "not-a-group-id" } as never, OWNER, AT)).toBeNull()
    const members = Array.from({ length: 150 }, (_, i) => ({ ref: { kind: "agent", ownerAccountId: OWNER, agentId: `a${i}` }, handle: `A${i}`, displayName: `Agent\n${i}`, role: "member", via: [], own: false, joinedSeq: 1 }))
    const detail = toGroupDetailView({ groupId: groupIdOf(1), name: "Line\none", routing: { policy: "facilitator", facilitator: { ownerAccountId: OWNER, agentId: "a1" } }, memberCount: 150, agentCount: 150, headSeq: 3, createdAt: 1, lastActivityAt: 2, lastMessage: null, readSeq: 0, unread: 0, settings: { chain: { maxRuns: 12, maxRunsPerAgent: 3 } }, members, activeTurns: [{ agent: { ownerAccountId: OWNER, agentId: "a1" }, grantSeq: 2 }, { agent: { ownerAccountId: "bad id", agentId: "a1" }, grantSeq: 2 }] } as never, OWNER, AT)!
    expect(detail.members).toHaveLength(GROUP_LIMITS.members)
    expect(detail.name).toBe("Line one")
    expect(detail.members[0]).toMatchObject({ name: "Agent 0" })
    expect(detail.activeTurns).toHaveLength(1)
    expect(detail.routing).toEqual({ policy: "facilitator", facilitator: { ownerAccountId: OWNER, agentId: "a1" } })
    // A facilitator that is not a valid ref falls back to a policy without one, not to an invented Agent.
    expect(toGroupSummaryView({ groupId: groupIdOf(1), name: "n", routing: { policy: "facilitator", facilitator: { agentId: 5 } } } as never, OWNER, AT)!.routing).toEqual({ policy: "facilitator" })
  })
})
