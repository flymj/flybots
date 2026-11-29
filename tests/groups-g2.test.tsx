// Group chat across machines (phase G2), the page's side and the IPC surface: pending posts that wait for the home and are reconciled when the
// logged event arrives, one timeline whichever engine the stream came through, machine chips, presence dots, the home banner, the members panel's
// move and take-over, the pre-G2 line, the new sentences for turn outcomes, and the validators of the new channels (nothing but names, ids and
// booleans cross).
import { describe, expect, test } from "bun:test"
import { NO_FILES_VIEW } from "../src/shared/attachments.ts"
import { NO_MEMORY_HEAD } from "../src/shared/group-memory.ts"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { GROUP_PRESENCE_WORDS, LEGACY_GROUP_TEXT, THIS_COMPUTER, turnOutcomeText, type GroupDetailView, type GroupEventView, type GroupMachineView, type GroupMemberView, type GroupPlaceView, type GroupSummaryView } from "../src/shared/groups.ts"
import type { AgentView, BotView } from "../src/shared/model.ts"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers } from "../src/shared/ipc.ts"
import { emptyTimeline, groupKey, groupsReducer, initialGroups, timelineReducer, type GroupTimeline, type TimelineAction } from "../src/renderer/state/groups.ts"
import { appReducer, initialState, selectedGroupBot, type AppState } from "../src/renderer/state/app-state.ts"
import { addableAcross, managementProblem, moveTargets } from "../src/renderer/state/group-members.ts"
import { agentChoices, createPayload, machinesFrom, remoteAgentChoices } from "../src/renderer/state/new-group.ts"
import { GroupMembersPanel } from "../src/renderer/components/GroupMembersPanel.tsx"
import { GroupRail } from "../src/renderer/components/GroupRail.tsx"
import { GroupTimeline as TimelineView } from "../src/renderer/components/GroupTimeline.tsx"
import { GroupView } from "../src/renderer/components/GroupView.tsx"
import { NewGroupDialogView } from "../src/renderer/components/NewGroupDialog.tsx"
import { newGroupDialog } from "../src/renderer/state/new-group.ts"

const O = "acct-local"
const S = "acct-srv"
const G = "G0000000000000000000000001"
const A1 = { ownerAccountId: O, agentId: "a1" }
const B1 = { ownerAccountId: S, agentId: "b1" }
const noop = () => undefined
const iconOf = () => "indigo-orbit" as const
const here: GroupPlaceView = { homeBotId: "voxloom", homeName: THIS_COMPUTER, viaHome: true, away: false, reason: null, since: null, legacy: false }
const away: GroupPlaceView = { homeBotId: "voxloom", homeName: THIS_COMPUTER, viaHome: false, away: true, reason: "This computer cannot be reached right now. The group stays readable here; what you post waits for it.", since: 1_700_000_000_000, legacy: false }
const summary = (partial: Partial<GroupSummaryView> = {}): GroupSummaryView => ({ groupId: G, botId: "voxloom", place: here, name: "Crew", routing: { policy: "mention_only" }, memberCount: 3, agentCount: 2, headSeq: 3, lastActivityAt: 5, lastMessage: null, readSeq: 0, unread: 0, ...partial })
const members: GroupMemberView[] = [
  { kind: "you", name: "You", handle: "You", role: "admin", via: [A1, B1], own: false },
  { kind: "agent", agent: A1, name: "Alpha", handle: "Alpha", role: "member", machine: THIS_COMPUTER, presence: "connected" },
  { kind: "agent", agent: B1, name: "Beta", handle: "Beta", role: "member", machine: "devbox", presence: "offline" },
]
const detail = (partial: Partial<GroupDetailView> = {}): GroupDetailView => ({ ...summary(), chain: { maxRuns: 12, maxRunsPerAgent: 3 }, waitSeconds: 1800, members, activeTurns: [], waiting: [], queued: [], memory: NO_MEMORY_HEAD, files: NO_FILES_VIEW, ...partial })
const machines: GroupMachineView[] = [
  { botId: "voxloom", name: THIS_COMPUTER, local: true, state: "ready", link: "linked", canHost: true },
  { botId: "srv-1", name: "devbox", local: false, state: "ready", link: "linked", canHost: true },
  { botId: "srv-2", name: "buildbox", local: false, state: "ready", link: "linked", canHost: true },
]
const agent = (id: string, owner: string, name: string): AgentView => ({ ref: `${owner}/${id}`, ownerAccountId: owner, agentId: id, name, enabled: true, owned: true, callable: true, kind: "local" } as AgentView)
const posted = (seq: number, eventId: string, text: string): GroupEventView => ({ seq, at: 1_000 + seq, eventId, type: "message.posted", author: { kind: "you" }, text, mentions: [] })
const apply = (tl: GroupTimeline, ...actions: TimelineAction[]): GroupTimeline => actions.reduce(timelineReducer, tl)
const pendingPost = { eventId: "evt-queued-1", text: "while away", mentions: [], at: 5, status: "sending" as const }

describe("a post that waits for the home", () => {
  test("it is queued when the engine took it into its outbox, and the logged event with the same id replaces it, once", () => {
    const sent = apply(emptyTimeline, { type: "post_start", post: pendingPost }, { type: "post_queued", eventId: "evt-queued-1" })
    expect(sent.pending).toEqual([{ ...pendingPost, status: "queued" }])
    const delivered = apply(sent, { type: "events", events: [posted(7, "evt-queued-1", "while away")] })
    expect(delivered.pending).toEqual([])
    expect(delivered.items.filter((item) => item.kind === "message")).toHaveLength(1)
    // The same event arriving again (the other engine's stream) changes nothing.
    expect(timelineReducer(delivered, { type: "events", events: [posted(7, "evt-queued-1", "while away")] })).toBe(delivered)
  })

  test("a queued post whose logged event was already folded is not queued again; a late 'queued' answer cannot bring a delivered post back", () => {
    const logged = apply(emptyTimeline, { type: "post_start", post: pendingPost }, { type: "events", events: [posted(7, "evt-queued-1", "while away")] })
    expect(timelineReducer(logged, { type: "post_queued", eventId: "evt-queued-1" }).pending).toEqual([])
    const seeded = timelineReducer(logged, { type: "seed_queued", posts: [{ eventId: "evt-queued-1", text: "while away", at: 5 }] })
    expect(seeded.pending).toEqual([])
  })

  test("the engine's own list of waiting posts is the truth: a window that was away shows them, and what the engine no longer holds disappears", () => {
    const seeded = apply(emptyTimeline, { type: "seed_queued", posts: [{ eventId: "evt-a-0001", text: "one", at: 1 }, { eventId: "evt-b-0002", text: "two", at: 2 }] })
    expect(seeded.pending.map((post) => [post.eventId, post.status])).toEqual([["evt-a-0001", "queued"], ["evt-b-0002", "queued"]])
    const afterWithdraw = timelineReducer(seeded, { type: "seed_queued", posts: [{ eventId: "evt-b-0002", text: "two", at: 2 }] })
    expect(afterWithdraw.pending.map((post) => post.eventId)).toEqual(["evt-b-0002"])
    // A post still being sent is the page's own and is not dropped by a list that does not have it yet.
    const sending = apply(afterWithdraw, { type: "post_start", post: pendingPost }, { type: "seed_queued", posts: [] })
    expect(sending.pending.map((post) => post.status)).toEqual(["sending"])
    // A withdraw the engine refused leaves the post with a note.
    expect(timelineReducer(seeded, { type: "post_note", eventId: "evt-a-0001", error: { code: "conflict", message: "It was already delivered" } }).pending[0]!.error?.message).toBe("It was already delivered")
  })

  test("a detail brings the engine's waiting posts into the timeline of the group", () => {
    const state = groupsReducer({ ...initialGroups, timelines: { [groupKey("", G)]: emptyTimeline } }, { type: "detail", botId: "voxloom", detail: detail({ queued: [{ eventId: "evt-a-0001", text: "one", at: 1 }] }) })
    expect(state.timelines[groupKey("", G)]!.pending.map((post) => post.eventId)).toEqual(["evt-a-0001"])
  })
})

describe("groups belong to the person", () => {
  test("a timeline is one whichever engine the events came through: a stream that switches engines repeats and drops nothing", () => {
    let groups = groupsReducer(initialGroups, { type: "timeline", botId: "voxloom", groupId: G, action: { type: "events", events: [posted(1, "evt-0001-aa", "a"), posted(2, "evt-0002-bb", "b")] } })
    groups = groupsReducer(groups, { type: "timeline", botId: "srv-1", groupId: G, action: { type: "events", events: [posted(2, "evt-0002-bb", "b"), posted(3, "evt-0003-cc", "c")] } })
    groups = groupsReducer(groups, { type: "timeline", botId: "voxloom", groupId: G, action: { type: "events", events: [posted(3, "evt-0003-cc", "c"), posted(4, "evt-0004-dd", "d")] } })
    expect(Object.keys(groups.timelines)).toHaveLength(1)
    expect(groups.timelines[groupKey("anything", G)]!.items.map((item) => item.seq)).toEqual([1, 2, 3, 4])
    expect(groups.timelines[groupKey("anything", G)]!.applied).toBe(4)
  })

  test("the list is one list: a row is replaced when the group is read through another engine; selecting a group leaves the selected bot alone; the group's bot is a hint that follows the row", () => {
    const bots: BotView[] = ["voxloom", "srv-1"].map((id) => ({ id, kind: "voxloom", name: id, removable: false, hasKey: false, capabilities: { conversations: true, approvals: true, streaming: true, taskGrouping: true, bundles: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: true, models: true, groups: true } }))
    let state: AppState = appReducer(initialState, { type: "bots", bots })
    state = appReducer(state, { type: "groups", action: { type: "list", rows: [summary()] } })
    state = appReducer(state, { type: "select_bot", id: "srv-1" })
    state = appReducer(state, { type: "select_group", botId: "voxloom", groupId: G })
    expect(state.selectedBotId).toBe("srv-1")
    expect(selectedGroupBot(state)).toBe("voxloom")
    state = appReducer(state, { type: "groups", action: { type: "list", rows: [summary({ botId: "srv-1", place: away })] } })
    expect(state.groups.list.rows).toHaveLength(1)
    expect(selectedGroupBot(state)).toBe("srv-1")
    expect(state.groups.selected).toBe(G)
  })
})

describe("machines on the page", () => {
  test("members carry a machine chip and a presence dot when the person has more than one machine; a single machine shows neither", () => {
    const html = renderToStaticMarkup(createElement(GroupMembersPanel, { detail: detail(), agents: [], machines, agentsOf: () => [], iconOf, onRename: async () => null, onRouting: async () => null, onWaitSeconds: async () => null, onAdd: async () => null, onRemove: async () => null, onDelete: async () => null, onClose: noop }))
    expect(html).toContain('class="chip group-machine">devbox<')
    expect(html).toContain(`aria-label="${GROUP_PRESENCE_WORDS.offline}"`)
    expect(html).toContain('presence-connected')
    expect(html).toContain("Lives on This computer")
    const single = renderToStaticMarkup(createElement(GroupMembersPanel, { detail: detail(), agents: [], machines: machines.slice(0, 1), agentsOf: () => [], iconOf, onRename: async () => null, onRouting: async () => null, onWaitSeconds: async () => null, onAdd: async () => null, onRemove: async () => null, onDelete: async () => null, onClose: noop }))
    expect(single).not.toContain("group-machine")
    expect(single).not.toContain("presence-")
  })

  test("your Agents on every machine can be added, each with its machine; a pre-G2 group says why, and so does a host others cannot reach", () => {
    const agentsOf = (id: string): AgentView[] => (id === "voxloom" ? [agent("a9", O, "Local extra")] : id === "srv-1" ? [agent("b9", S, "Server extra")] : [])
    const rows = addableAcross(agentsOf, machines, detail())
    expect(rows.map((row) => [row.agent.name, row.machine, row.disabled])).toEqual([["Local extra", THIS_COMPUTER, null], ["Server extra", "devbox", null]])
    const legacy = addableAcross(agentsOf, machines, detail({ place: { ...here, legacy: true } }))
    expect(legacy.find((row) => row.agent.name === "Server extra")!.disabled).toBe(LEGACY_GROUP_TEXT)
    expect(legacy.find((row) => row.agent.name === "Local extra")!.disabled).toBeNull()
    const noHost = addableAcross(agentsOf, [{ ...machines[0]!, canHost: false, hostReason: "no address" }, ...machines.slice(1)], detail())
    expect(noHost.find((row) => row.agent.name === "Server extra")!.disabled).toBe("no address")
    // A group that lives on a server cannot take Agents of another server.
    const onServer = detail({ place: { ...here, homeBotId: "srv-1", homeName: "devbox" } })
    expect(addableAcross((id) => (id === "srv-2" ? [agent("c1", "acct-s2", "Gamma")] : []), machines, onServer)[0]!.disabled).toContain("each server is connected to this computer only")
    const html = renderToStaticMarkup(createElement(GroupMembersPanel, { detail: detail({ place: { ...here, legacy: true } }), agents: [], machines, agentsOf, iconOf, onRename: async () => null, onRouting: async () => null, onWaitSeconds: async () => null, onAdd: async () => null, onRemove: async () => null, onDelete: async () => null, onClose: noop }))
    expect(html).toContain("made before groups could span machines")
  })

  test("move targets are the other machines that can host; the one that cannot says why; management waits for an absent home", () => {
    const targets = moveTargets([machines[0]!, { ...machines[1]!, canHost: false, hostReason: "no address" }, machines[2]!], detail())
    // Beta lives on the server "devbox": it cannot reach another server's group, so moving there is not offered; the first target cannot host.
    expect(targets.map((t) => [t.machine.name, t.disabled])).toEqual([["devbox", "no address"], ["buildbox", "Agents on other servers could not reach buildbox: each server is connected to this computer only."]])
    expect(managementProblem(detail())).toBeNull()
    expect(managementProblem(detail({ place: away }))).toBe("This group lives on This computer, which is not connected")
    const html = renderToStaticMarkup(createElement(GroupMembersPanel, { detail: detail({ place: away, botId: "srv-1" }), agents: [], machines, agentsOf: () => [], readBotId: "srv-1", onTakeOver: async () => null, onMove: async () => null, iconOf, onRename: async () => null, onRouting: async () => null, onWaitSeconds: async () => null, onAdd: async () => null, onRemove: async () => null, onDelete: async () => null, onClose: noop }))
    expect(html).toContain("which is not connected")
    expect(html).toContain("Take this group over here…")
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Move this group to devbox<\/button>/u)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Delete group…<\/button>/u)
    const up = renderToStaticMarkup(createElement(GroupMembersPanel, { detail: detail(), agents: [], machines, agentsOf: () => [], onMove: async () => null, iconOf, onRename: async () => null, onRouting: async () => null, onWaitSeconds: async () => null, onAdd: async () => null, onRemove: async () => null, onDelete: async () => null, onClose: noop }))
    expect(up).toContain("Move this group to devbox")
    expect(up).not.toContain("Take this group over")
  })

  test("the header says where the group lives and the banner says the home is away, with what happens to a post", () => {
    const api = { post: async () => true, retry: async () => undefined, dismiss: noop, loadEarlier: async () => undefined, rename: async () => null, setRouting: async () => null, setWaitSeconds: async () => null, addAgent: async () => null, removeAgent: async () => null, deleteGroup: async () => null }
    const html = renderToStaticMarkup(createElement(GroupView, { summary: summary({ place: away }), detail: detail({ place: away }), detailError: null, timeline: emptyTimeline, agents: [], api }))
    expect(html).toContain("lives on this computer")
    expect(html).toContain("home is away")
    expect(html).toContain("This computer is away since")
    expect(html).toContain("what you post waits for This computer and is sent when it returns")
    const fine = renderToStaticMarkup(createElement(GroupView, { summary: summary(), detail: detail(), detailError: null, timeline: emptyTimeline, agents: [], api }))
    expect(fine).not.toContain("group-home-banner")
  })

  test("a waiting post is drawn as waiting for the home with a Withdraw button; a failed withdraw says why", () => {
    const tl = apply(emptyTimeline, { type: "events", events: [] }, { type: "post_start", post: pendingPost }, { type: "post_queued", eventId: "evt-queued-1" }, { type: "post_note", eventId: "evt-queued-1", error: { code: "conflict", message: "It is being delivered right now" } })
    const html = renderToStaticMarkup(createElement(TimelineView, { timeline: tl, detail: detail({ place: away }), iconOf, actions: { retry: noop, dismiss: noop, loadEarlier: noop, withdraw: noop }, homeName: "This computer" }))
    expect(html).toContain("Waiting for This computer: it is sent when it is back.")
    expect(html).toContain("Withdraw")
    expect(html).toContain("It is being delivered right now")
    expect(html).toContain("while away")
  })

  test("the rail lists the person's groups with the machine they live on and an 'away' mark; it does not depend on the selected bot", () => {
    const bots: BotView[] = [{ id: "voxloom", kind: "voxloom", name: "VoxLoom", removable: false, hasKey: false, capabilities: { groups: true } as never }]
    const list = { status: "ok" as const, error: null, rows: [summary(), summary({ groupId: "G0000000000000000000000002", name: "On devbox", botId: "srv-1", place: { ...here, homeBotId: "srv-1", homeName: "devbox" } }), summary({ groupId: "G0000000000000000000000003", name: "Away one", place: away })] }
    const html = renderToStaticMarkup(createElement(GroupRail, { bots, list, selectedGroupId: null, onSelect: noop, onNew: noop }))
    expect(html).toContain("On devbox")
    expect(html).toContain('class="chip group-machine">devbox<')
    expect(html).toContain("home is away")
    expect(html.match(/class="row group-row/gu)).toHaveLength(3)
    expect(html).not.toContain(">This computer<")
  })

  test("New group asks where it lives, says the honest line, shows each Agent's machine and can link two remote Agents through a local home without a local Agent", () => {
    const ms = machinesFrom([], { machines })
    expect(ms).toHaveLength(3)
    const bots: BotView[] = [{ id: "voxloom", kind: "voxloom", name: "VoxLoom", removable: false, hasKey: false, capabilities: null }]
    const agentsOf = (id: string) => id === "srv-1" ? [agent("b1", S, "Beta")] : [agent("c1", "acct-s2", "Gamma")]
    const choices = [...agentChoices([], bots, "voxloom", [], machines), ...remoteAgentChoices(agentsOf, machines, "voxloom")]
    const dialog = { ...newGroupDialog("voxloom"), name: "Remote team", picked: [`${S}/b1`, "acct-s2/c1"] }
    const render = (rows: typeof choices) => renderToStaticMarkup(createElement(NewGroupDialogView, { dialog, dispatch: noop, choices: rows, agentsError: null, hosts: ms, onHost: noop, onCreate: noop, onClose: noop }))
    const html = render(choices)
    expect(html).toContain("Lives on")
    expect(html).toContain("Others can post while it is running.")
    expect(html).toContain('class="chip group-machine">devbox<')
    expect(html).toMatch(/<button class="primary">Create<\/button>/)
    expect(createPayload(dialog, choices)?.agents).toEqual([B1, { ownerAccountId: "acct-s2", agentId: "c1" }])
    const unlinked = remoteAgentChoices(agentsOf, machines.map(machine => machine.botId === "srv-2" ? { ...machine, link: "failed" } : machine), "voxloom")
    expect(createPayload(dialog, unlinked)).toBeNull()
    expect(render(unlinked)).toMatch(/<button class="primary" disabled="">Create<\/button>/)
    // Two servers do not reach one another: the Agent of the other server is disabled with the reason.
    const onServer = remoteAgentChoices((id) => (id === "srv-2" ? [agent("c1", "acct-s2", "Gamma")] : undefined), machines, "srv-1")
    expect(onServer[0]!.disabled).toContain("each server is connected to this computer only")
    const noAddress = remoteAgentChoices((id) => (id === "srv-1" ? [agent("b1", S, "Beta")] : undefined), [{ ...machines[0]!, canHost: false, hostReason: "no address" }, ...machines.slice(1)], "voxloom")
    expect(noAddress[0]!.disabled).toBe("no address")
  })
})

describe("what a turn on another machine says", () => {
  test("engine_offline and replica_behind are said in words, with what to do", () => {
    expect(turnOutcomeText("Beta", "unavailable", "engine_offline")).toContain("not connected to this group right now")
    expect(turnOutcomeText("Beta", "unavailable", "engine_offline")).toContain("mention it again")
    expect(turnOutcomeText("Beta", "unavailable", "replica_behind")).toContain("had not caught up yet")
  })
})

describe("the validators of the machine channels", () => {
  const reject = (channel: keyof typeof parsers, payload: unknown): void => { expect(() => parsers[channel](payload)).toThrow(IpcValidationError) }
  test("links takes nothing; move and takeover name a group and a machine; withdraw a group and a post; every one is for the chat window only", () => {
    expect(parsers[CHANNELS.groupsLinks](undefined)).toBeUndefined()
    reject(CHANNELS.groupsLinks, {})
    expect(parsers[CHANNELS.groupsMove]({ groupId: G, to: "srv-1" })).toEqual({ groupId: G, to: "srv-1" })
    expect(parsers[CHANNELS.groupsTakeover]({ groupId: G, to: "srv-1" })).toEqual({ groupId: G, to: "srv-1" })
    expect(parsers[CHANNELS.groupsWithdraw]({ botId: "voxloom", groupId: G, eventId: "evt-12345678" })).toEqual({ botId: "voxloom", groupId: G, eventId: "evt-12345678" })
    reject(CHANNELS.groupsMove, { groupId: G })
    reject(CHANNELS.groupsMove, { groupId: "short", to: "srv-1" })
    reject(CHANNELS.groupsMove, { groupId: G, to: "../x", extra: 1 })
    reject(CHANNELS.groupsTakeover, { groupId: G, to: "srv-1", force: true }) // the confirmation is native: the page cannot say "force"
    reject(CHANNELS.groupsWithdraw, { botId: "voxloom", groupId: G, eventId: "x" })
    for (const channel of [CHANNELS.groupsLinks, CHANNELS.groupsMove, CHANNELS.groupsTakeover, CHANNELS.groupsWithdraw]) expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
  })
})
