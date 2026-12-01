// Imported A2A Agents in groups, page side (SDK 1.4.26): who may be picked and why not, the chip and the disclosure in New group, Members and the
// timeline, the memory section's words, and every turn reason in sentences. Pure state first, then the markup.
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { GROUP_A2A_TURN_REASONS, GROUP_MEMBER_AGENT_KINDS } from "../vendor/voxloom-agent-client/src/index.ts"
import { NO_FILES_VIEW } from "../src/shared/attachments.ts"
import { NO_MEMORY_HEAD } from "../src/shared/group-memory.ts"
import { A2A_BOT_HINT, A2A_LINE, A2A_NO_CARD, A2A_NO_MEMORY, NOT_OWNER_TEXT, a2aEngineTooOld, turnOutcomeText, type GroupDetailView, type GroupEventView, type GroupMachineView, type GroupMemberView } from "../src/shared/groups.ts"
import type { AgentView, BotView } from "../src/shared/model.ts"
import { GroupMemorySection } from "../src/renderer/components/GroupMemorySection.tsx"
import { GroupMembersPanel } from "../src/renderer/components/GroupMembersPanel.tsx"
import { GroupTimeline } from "../src/renderer/components/GroupTimeline.tsx"
import { NewGroupDialogView } from "../src/renderer/components/NewGroupDialog.tsx"
import { addableAcross, addableRows, joinProblem } from "../src/renderer/state/group-members.ts"
import { agentChoices, newGroupDialog, newGroupReducer, pickedA2a, remoteAgentChoices, startFromAgent } from "../src/renderer/state/new-group.ts"
import { emptyTimeline, timelineReducer, type TimelineAction } from "../src/renderer/state/groups.ts"

const O = "acct-owner"
const G = "G0000000000000000000000001"
const noop = () => undefined
const esc = (text: string): string => text.replaceAll("'", "&#x27;")
const iconOf = () => "indigo-orbit" as const
const here = { homeBotId: "voxloom", homeName: "This computer", viaHome: true, away: false, reason: null, since: null, legacy: false }
const bot = (id = "voxloom", a2a = true, extra: Partial<BotView> = {}): BotView => ({ id, kind: "voxloom", name: id === "voxloom" ? "VoxLoom" : id, removable: false, hasKey: false, ...(id === "voxloom" ? {} : { server: id }), capabilities: { groups: true, ...(a2a ? { groupA2aMembers: true } : {}) } as BotView["capabilities"], ...extra })
const agent = (id: string, extra: Partial<AgentView> = {}): AgentView => ({ ref: `${O}/${id}`, ownerAccountId: O, agentId: id, name: id, enabled: true, owned: true, callable: true, kind: "local", ...extra })
const imported = (extra: Partial<AgentView> = {}): AgentView => agent("imp", { kind: "a2a", name: "Provider Agent", ...extra })
const A1 = { ownerAccountId: O, agentId: "a1" }
const IMP = { ownerAccountId: O, agentId: "imp" }
const members: GroupMemberView[] = [
  { kind: "you", name: "You", handle: "You", role: "admin", via: [A1, IMP], own: false },
  { kind: "agent", agent: A1, name: "Builder", handle: "Builder", role: "member" },
  { kind: "agent", agent: IMP, name: "Provider Agent", handle: "Provider", role: "member", agentKind: "a2a" },
]
const detail = (partial: Partial<GroupDetailView> = {}): GroupDetailView => ({
  groupId: G, botId: "voxloom", place: here, name: "Room", routing: { policy: "mention_only" }, memberCount: 3, agentCount: 2, headSeq: 9, lastActivityAt: 5, lastMessage: null, readSeq: 0, unread: 0,
  chain: { maxRuns: 12, maxRunsPerAgent: 3 }, openRouting: true, a2aMembers: true, floor: "quiet", waitSeconds: 1800, members, activeTurns: [], waiting: [], queued: [], memory: NO_MEMORY_HEAD, files: NO_FILES_VIEW,
  people: { multiPerson: false, myRole: "admin", closed: null }, ...partial,
})

describe("who can be picked", () => {
  test("an Agent you imported is pickable when the machine that holds it and the group's home take A2A members", () => {
    expect(joinProblem(imported(), { owner: { name: "This computer", supported: true }, home: { name: "This computer", supported: true } })).toBeNull()
  })

  test("otherwise it says which machine's VoxLoom is too old, the holder first", () => {
    expect(joinProblem(imported(), { owner: { name: "devbox", supported: false }, home: { name: "This computer", supported: true } })).toBe(a2aEngineTooOld("devbox", "owner"))
    expect(joinProblem(imported(), { owner: { name: "devbox", supported: true }, home: { name: "This computer", supported: false } })).toBe(a2aEngineTooOld("This computer", "home"))
    expect(a2aEngineTooOld("devbox", "owner")).toContain("VoxLoom on devbox is too old")
    expect(a2aEngineTooOld("This computer", "home")).toContain("where this group lives")
  })

  test("someone else's, a disabled and a card-less import keep their own reasons", () => {
    const ends = { owner: { name: "m", supported: true }, home: { name: "m", supported: true } }
    expect(joinProblem(imported({ owned: false }), ends)).toBe(NOT_OWNER_TEXT)
    expect(joinProblem(imported({ enabled: false }), ends)).toBe("Disabled")
    expect(joinProblem(imported({ callable: false }), ends)).toBe(A2A_NO_CARD)
    expect(joinProblem(imported({ callable: false, callableReason: "Not available right now" }), ends)).toBe("Not available right now")
  })

  test("New group: an import is pickable and marked, a local Agent is unchanged, and an old engine shows the reason", () => {
    const choices = agentChoices([agent("a1"), imported()], [bot()], "voxloom")
    expect(choices.map((c) => [c.name, c.disabled, c.a2a?.line])).toEqual([["a1", null, undefined], ["Provider Agent", null, A2A_LINE]])
    const old = agentChoices([imported()], [bot("voxloom", false)], "voxloom")[0]!
    expect(old.disabled).toBe(a2aEngineTooOld("This computer", "owner"))
    expect(old.a2a).toBeDefined()
  })

  test("New group: the Agent of another machine needs that machine and the chosen home to take it", () => {
    const machines: GroupMachineView[] = [
      { botId: "voxloom", name: "This computer", local: true, state: "ready", link: "linked", canHost: true },
      { botId: "srv", name: "devbox", local: false, state: "ready", link: "linked", canHost: true },
    ]
    const of = (id: string) => (id === "srv" ? [imported()] : undefined)
    expect(remoteAgentChoices(of, machines, "voxloom", [bot(), bot("srv")])[0]!.disabled).toBeNull()
    expect(remoteAgentChoices(of, machines, "voxloom", [bot(), bot("srv", false)])[0]!.disabled).toBe(a2aEngineTooOld("devbox", "owner"))
    expect(remoteAgentChoices(of, machines, "voxloom", [bot("voxloom", false), bot("srv")])[0]!.disabled).toBe(a2aEngineTooOld("This computer", "home"))
  })

  test("a standalone A2A bot that exists only in Flybots says what to do, and names a button that is in the rail", () => {
    const peer: BotView = { id: "p", kind: "a2a", name: "Peer", host: "peer.example", capabilities: null, removable: true, hasKey: false }
    expect(agentChoices([], [bot(), peer], "voxloom")[0]).toMatchObject({ target: null, disabled: A2A_BOT_HINT })
    expect(A2A_BOT_HINT).toBe("Import this Agent into VoxLoom (Import Agent… next to Agents) to add it to a group.")
  })

  test("Members: your import is addable on the home's machine; another machine's import needs that machine's capability", () => {
    const g = detail({ members: members.slice(0, 2), memberCount: 2, agentCount: 1 })
    expect(addableRows([imported()], g).map((row) => row.disabled)).toEqual([null])
    expect(addableRows([imported()], { ...g, a2aMembers: false })[0]!.disabled).toBe(a2aEngineTooOld("This computer", "home"))
    const machines: GroupMachineView[] = [
      { botId: "voxloom", name: "This computer", local: true, state: "ready", link: "linked", canHost: true },
      { botId: "srv", name: "devbox", local: false, state: "ready", link: "linked", canHost: true },
    ]
    const rows = (bots: BotView[]) => addableAcross((id) => (id === "srv" ? [imported()] : []), machines, g, bots)
    expect(rows([bot(), bot("srv")])[0]).toMatchObject({ machine: "devbox", disabled: null })
    expect(rows([bot(), bot("srv", false)])[0]!.disabled).toBe(a2aEngineTooOld("devbox", "owner"))
  })

  test("New group… from the chat of an imported Agent follows the same rule", () => {
    expect(startFromAgent([bot()], bot(), imported())?.availability).toEqual({ kind: "enabled" })
    expect(startFromAgent([bot("voxloom", false)], bot("voxloom", false), imported())?.availability).toEqual({ kind: "disabled", reason: a2aEngineTooOld("This computer", "owner") })
  })
})

describe("what the page draws", () => {
  const choices = agentChoices([agent("a1"), imported()], [bot()], "voxloom")
  const dlg = (...actions: Parameters<typeof newGroupReducer>[1][]) => actions.reduce(newGroupReducer, newGroupDialog("voxloom"))
  const view = (d: ReturnType<typeof dlg>) => renderToStaticMarkup(createElement(NewGroupDialogView, { dialog: d, dispatch: noop, choices, agentsError: null, hosts: [], onHost: noop, onCreate: noop, onClose: noop }))

  test("New group: the row carries the A2A chip and the disclosure; picking it repeats the sentence above Create, as a note", () => {
    const before = view(dlg())
    expect(before).toContain(">A2A</span>")
    expect(before).toContain(esc(A2A_LINE))
    expect(before).not.toContain("group-a2a-note")
    const picked = dlg({ type: "name", value: "Crew" }, { type: "toggle", key: `${O}/imp`, on: true })
    expect(pickedA2a(picked, choices)).toBe(true)
    const html = view(picked)
    expect(html).toContain("group-a2a-note")
    expect(html.indexOf("group-a2a-note")).toBeLessThan(html.indexOf(">Create<"))
    expect(html).not.toMatch(/<button class="primary" disabled="">/u)
    expect(view(dlg({ type: "toggle", key: `${O}/a1`, on: true }))).not.toContain("group-a2a-note")
  })

  const panel = (d: GroupDetailView, list: AgentView[]) => renderToStaticMarkup(createElement(GroupMembersPanel, { detail: d, agents: list, bots: [bot()], iconOf, onRename: async () => null, onRouting: async () => null, onAdd: async () => null, onRemove: async () => null, onDelete: async () => null, onClose: noop }))

  test("Members: the member shows the chip and the sentence; a row to add shows them too", () => {
    const html = panel(detail(), [])
    expect(html).toContain('class="chip a2a-chip"')
    expect(html).toContain(esc(A2A_LINE))
    expect(html).not.toContain("Provider Agent</span><span class=\"muted\"> — your Agent")
    const add = panel(detail({ members: members.slice(0, 2) }), [imported()])
    expect(add).toContain('aria-label="Add Provider Agent"')
    expect(add).toContain(esc(A2A_LINE))
    expect(add).not.toMatch(/<button[^>]*disabled=""[^>]*aria-label="Add Provider Agent"/u)
  })

  test("Members: when the home is too old the row is disabled with the machine to update", () => {
    const html = panel(detail({ members: members.slice(0, 2), a2aMembers: false }), [imported()])
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Add Provider Agent"/u)
    expect(html).toContain("VoxLoom on This computer, where this group lives, is too old")
  })

  test("Memory: an external member shows a sentence instead of controls, a local one keeps its controls", () => {
    const state = { status: "ready", error: null, overview: { policy: "may_be_learnt", agents: [
      { agent: A1, name: "Builder", supported: true, promote: "ask", onLeave: "purge", lastPassAt: 0 },
      { agent: IMP, name: "Provider Agent", supported: true, promote: "ask", onLeave: "purge", lastPassAt: 0 },
    ] } }
    const memory = { state, setPolicy: async () => null, setAgent: async () => null, forget: async () => ({ error: "x" }) }
    const html = renderToStaticMarkup(createElement(GroupMemorySection, { detail: detail({ memory: { ...NO_MEMORY_HEAD, supported: true } }), memory: memory as never, blocked: null }))
    expect(html).toContain(A2A_NO_MEMORY)
    expect(html).toContain('aria-label="Builder: promote"')
    expect(html).not.toContain('aria-label="Provider Agent: promote"')
    expect(html).not.toContain("Forget what Provider Agent")
  })

  test("the timeline marks an external author's messages with the chip", () => {
    const tl = [{ type: "events", events: [{ seq: 5, at: 1_700_000_000_000, eventId: "evt-00000005-1", type: "message.posted", author: { kind: "agent", agent: IMP }, text: "Hello from the provider", mentions: [] } as unknown as GroupEventView] } as TimelineAction].reduce(timelineReducer, emptyTimeline)
    const html = renderToStaticMarkup(createElement(GroupTimeline, { timeline: tl, detail: detail(), iconOf, actions: { loadEarlier: noop } as never }))
    expect(html).toContain("Hello from the provider")
    expect(html).toContain(">A2A</span>")
  })
})

describe("turn outcomes in words", () => {
  test("the kinds the page knows are the SDK's", () => {
    expect([...GROUP_MEMBER_AGENT_KINDS]).toEqual(["qca", "a2a"])
  })

  test("every a2a reason has its own sentence that says what the owner can do, and none falls back to the generic one", () => {
    const sentences = new Map<string, string>()
    for (const reason of GROUP_A2A_TURN_REASONS) {
      const outcome = reason === "a2a_needs_input" || reason === "a2a_rejected" || reason === "a2a_cancelled_by_provider" || reason === "a2a_failed" || reason === "a2a_unknown_outcome" ? "failed" : "unavailable"
      const text = turnOutcomeText("Provider Agent", outcome, reason)
      expect(text).not.toBeNull()
      expect(text).not.toBe(`Provider Agent ${outcome === "failed" ? "could not answer." : "is unavailable."}`)
      expect(text).not.toMatch(/Qoder/u)
      sentences.set(reason, text!)
    }
    expect(new Set(sentences.values()).size).toBe(GROUP_A2A_TURN_REASONS.length)
    expect(sentences.get("a2a_key_missing")).toContain("import the Agent again")
    expect(sentences.get("a2a_auth_refused")).toContain("refused the key")
    expect(sentences.get("a2a_certificate")).toContain("certificate")
    expect(sentences.get("a2a_gone")).toContain("remove it from the group")
  })

  test("a reason this app does not know still falls back to the generic sentence (the engine's detail is shown beside it)", () => {
    expect(turnOutcomeText("X", "failed", "a2a_brand_new")).toBe("X could not answer.")
  })
})
