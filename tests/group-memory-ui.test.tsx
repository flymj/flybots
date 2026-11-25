// Group memory in the chat window (phase G3), renderToStaticMarkup: the pin proposal row, its trace, the dock, the Pinned panel and the
// timeline; the reducers that say where a proposal stands (pure); and the group view with and without group memory.
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { GroupMemoryHeadView } from "../src/shared/group-memory.ts"
import { NO_MEMORY_HEAD } from "../src/shared/group-memory.ts"
import type { GroupDetailView, GroupEventView, GroupMemberView, GroupSummaryView } from "../src/shared/groups.ts"
import type { AgentView } from "../src/shared/model.ts"
import { GroupPinsPanel, PinDock, PinProposalRow, PinTrace, type PinActions } from "../src/renderer/components/GroupPins.tsx"
import { GroupTimeline } from "../src/renderer/components/GroupTimeline.tsx"
import { GroupView } from "../src/renderer/components/GroupView.tsx"
import { emptyTimeline, groupReadsForHint, groupsReducer, initialGroups, pinStatusOf, pinTraceText, timelineReducer, type GroupTimeline as Timeline, type TimelineAction } from "../src/renderer/state/groups.ts"

const O = "acct-owner"
const A1 = { ownerAccountId: O, agentId: "a1" }
const A2 = { ownerAccountId: O, agentId: "a2" }
const G = "G0000000000000000000000001"
const noop = () => undefined
const here = { homeBotId: "voxloom", homeName: "This computer", viaHome: true, away: false, reason: null, since: null, legacy: false }
const row = (): GroupSummaryView => ({ groupId: G, botId: "voxloom", place: here, name: "Release crew", routing: { policy: "mention_only" }, memberCount: 3, agentCount: 2, headSeq: 9, lastActivityAt: 5, lastMessage: null, readSeq: 4, unread: 0 })
const members: GroupMemberView[] = [
  { kind: "you", name: "You", handle: "You", role: "admin", via: [A1, A2], own: false },
  { kind: "agent", agent: A1, name: "Builder", handle: "Builder", role: "member" },
  { kind: "agent", agent: A2, name: "Reviewer", handle: "Reviewer", role: "member" },
]
const head = (partial: Partial<GroupMemoryHeadView> = {}): GroupMemoryHeadView => ({ supported: true, policy: "may_be_learnt", pins: [], proposals: [], ...partial })
const detail = (memory: GroupMemoryHeadView = head(), partial: Partial<GroupDetailView> = {}): GroupDetailView => ({ ...row(), chain: { maxRuns: 12, maxRunsPerAgent: 3 }, members, waitSeconds: 1800, activeTurns: [], waiting: [], queued: [], memory, ...partial })
const agent = (id: string): AgentView => ({ ref: `${O}/${id}`, ownerAccountId: O, agentId: id, name: id === "a1" ? "Builder" : "Reviewer", enabled: true, owned: true, callable: true, kind: "local" })
let n = 0
const at = (seq: number) => ({ seq, at: 1_700_000_000_000 + seq * 1000, eventId: `evt-${String(seq).padStart(8, "0")}-${++n}` })
const apply = (...actions: TimelineAction[]): Timeline => actions.reduce(timelineReducer, emptyTimeline)
const proposed = (seq: number, pinId = "pin-1", text = "Release window is Wednesday"): GroupEventView => ({ ...at(seq), type: "pin.proposed", pinId, text, proposer: A1, sources: 2 })
const decided = (seq: number, type: "pin.added" | "pin.rejected" | "pin.removed", pinId = "pin-1"): GroupEventView => (type === "pin.added"
  ? { ...at(seq), type, pinId, text: "Release window is Wednesday", by: { kind: "you" } } : { ...at(seq), type, pinId, by: { kind: "you" } })
const iconOf = () => "indigo-orbit" as const
const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/gu)].map((m) => m[1]!.replace(/<[^>]+>/gu, ""))
const actions = (status: PinActions["statusOf"], extra: Partial<PinActions> = {}): PinActions => ({ statusOf: status, busy: new Set(), errors: {}, decide: noop, ...extra })

describe("the pin row, its trace and the dock", () => {
  test("a proposal is one compact row: who proposes what, with Confirm and Reject, in the approval dock's row style", () => {
    const html = renderToStaticMarkup(createElement(PinProposalRow, { pinId: "pin-1", agentName: "Builder", text: "Release window is Wednesday", sources: 2, busy: false, onDecide: noop }))
    expect(html).toContain("Builder proposes to pin:")
    expect(html).toContain("Release window is Wednesday")
    expect(html).toContain('class="ask approval pin-proposal"')
    expect(buttons(html)).toEqual(["Confirm", "Reject"])
    expect(html).toContain("cites 2 messages")
  })

  test("while it is being decided the buttons are off, and a refusal is said under the row", () => {
    const html = renderToStaticMarkup(createElement(PinProposalRow, { pinId: "pin-1", agentName: "Builder", text: "x", sources: 0, busy: true, error: "The proposal changed while you looked at it.", onDecide: noop }))
    expect(html.match(/disabled=""/gu)).toHaveLength(2)
    expect(html).toContain('role="alert"')
    expect(html).toContain("The proposal changed")
    expect(html).not.toContain("cites")
  })

  test("agent text is plain text, never markup", () => {
    const html = renderToStaticMarkup(createElement(PinProposalRow, { pinId: "pin-1", agentName: "<b>Builder</b>", text: "<img src=x onerror=alert(1)>", sources: 0, busy: false, onDecide: noop }))
    expect(html).not.toContain("<img")
    expect(html).not.toContain("<b>Builder")
    expect(html).toContain("&lt;img")
  })

  test("a settled proposal is one line, with how it ended", () => {
    const line = (status: Parameters<typeof PinTrace>[0]["status"]) => renderToStaticMarkup(createElement(PinTrace, { agentName: "Builder", text: "Use bun", status }))
    expect(line({ state: "added", by: { kind: "you" } })).toContain("Builder proposed to pin: “Use bun”. Pinned by you.")
    expect(line({ state: "rejected", by: { kind: "you" } })).toContain("Not pinned: rejected by you.")
    expect(line({ state: "removed", by: { kind: "person", name: "Li Wei" } })).toContain("Pinned, then removed by Li Wei.")
    expect(line({ state: "decided" })).toContain("Decided.")
    expect(pinTraceText("Builder", "t", { state: "added", by: null })).toBe("Builder proposed to pin: “t”. Pinned.")
    expect(buttons(line({ state: "added", by: null }))).toEqual([])
  })

  test("the dock lists every waiting proposal above the composer, with a count when there are several; none draws nothing", () => {
    const nameOf = (agentRef: { agentId: string }) => (agentRef.agentId === "a1" ? "Builder" : "Reviewer")
    const proposals = [{ pinId: "p1", text: "One", proposer: A1, sources: 1, proposedSeq: 3 }, { pinId: "p2", text: "Two", proposer: A2, sources: 0, proposedSeq: 4 }]
    const html = renderToStaticMarkup(createElement(PinDock, { proposals, nameOf, actions: actions(() => ({ state: "pending" })) }))
    expect(html).toContain('aria-label="Pin proposals waiting for you (2)"')
    expect(html).toContain("2 pin proposals are waiting for you")
    expect(html).toContain("Builder proposes to pin:")
    expect(html).toContain("Reviewer proposes to pin:")
    expect(buttons(html)).toEqual(["Confirm", "Reject", "Confirm", "Reject"])
    expect(renderToStaticMarkup(createElement(PinDock, { proposals: [], nameOf, actions: actions(() => ({ state: "pending" })) }))).toBe("")
    expect(renderToStaticMarkup(createElement(PinDock, { proposals: proposals.slice(0, 1), nameOf, actions: actions(() => ({ state: "pending" })) }))).not.toContain("are waiting")
  })
})

describe("the Pinned panel", () => {
  const pins = [{ pinId: "p1", text: "Release window is Wednesday", addedSeq: 5, confirmedBy: { kind: "you" as const } }, { pinId: "p2", text: "Use bun", addedSeq: 6, confirmedBy: { kind: "person" as const, name: "Li Wei" } }]
  const panel = (props: Partial<Parameters<typeof GroupPinsPanel>[0]> = {}) => renderToStaticMarkup(createElement(GroupPinsPanel, { pins, addedAt: (id) => (id === "p1" ? 1_700_000_000_000 : null), removable: true, blocked: null, busy: new Set(), error: null, onRemove: noop, onClose: noop, ...props }))

  test("lists each pin with who confirmed it (and the day when this window saw it) and a Remove", () => {
    const html = panel()
    expect(html).toContain("Release window is Wednesday")
    expect(html).toContain("Confirmed by you, ")
    expect(html).toContain("Confirmed by Li Wei")
    expect(buttons(html).filter((label) => label === "Remove")).toHaveLength(2)
    expect(html).toContain("An Agent can only propose; a person confirms.")
  })

  test("an empty board says how a pin comes to be; a home that is away disables Remove with the reason", () => {
    expect(panel({ pins: [] })).toContain("Nothing is pinned yet")
    const away = panel({ blocked: "This group lives on Office, which is not connected" })
    expect(away).toContain("which is not connected")
    expect(away.match(/<button[^>]*disabled=""[^>]*>Remove<\/button>/gu)).toHaveLength(2)
    expect(panel({ error: "That pin is not there any more." })).toContain("That pin is not there any more.")
    expect(buttons(panel({ removable: false }))).not.toContain("Remove")
  })
})

describe("where a proposal stands (pure)", () => {
  test("the log's later events decide, in whatever order they arrive; history can not undo a newer fate", () => {
    const tl = apply({ type: "events", events: [decided(7, "pin.added")] }, { type: "history", events: [proposed(3), decided(5, "pin.rejected")] })
    expect(tl.items.filter((item) => item.kind === "pin")).toHaveLength(1)
    expect(tl.pinFates["pin-1"]).toMatchObject({ state: "added", seq: 7 })
    expect(apply({ type: "events", events: [proposed(3), decided(5, "pin.added"), decided(9, "pin.removed")] }).pinFates["pin-1"]).toMatchObject({ state: "removed", seq: 9 })
    // The same events again change nothing.
    expect(timelineReducer(tl, { type: "events", events: [decided(7, "pin.added")] })).toBe(tl)
  })

  test("the group's own list of waiting proposals is the truth; without it the log is", () => {
    const waiting = head({ proposals: [{ pinId: "pin-1", text: "t", proposer: A1, sources: 1, proposedSeq: 3 }] })
    const tl = apply({ type: "events", events: [proposed(3)] })
    expect(pinStatusOf(tl, detail(waiting), "pin-1")).toEqual({ state: "pending" })
    expect(pinStatusOf(tl, undefined, "pin-1")).toEqual({ state: "pending" })
    // Decided somewhere else and not yet in this window's log: no longer pending, how it ended is read from the pin list, else "decided".
    expect(pinStatusOf(tl, detail(head({ pins: [{ pinId: "pin-1", text: "t", addedSeq: 5, confirmedBy: { kind: "you" } }] })), "pin-1")).toEqual({ state: "added", by: null })
    expect(pinStatusOf(tl, detail(head()), "pin-1")).toEqual({ state: "decided" })
    const done = apply({ type: "events", events: [proposed(3), decided(5, "pin.rejected")] })
    expect(pinStatusOf(done, detail(head()), "pin-1")).toMatchObject({ state: "rejected" })
    expect(pinStatusOf(done, undefined, "pin-1")).toMatchObject({ state: "rejected" })
    // An engine without group memory says nothing: the log decides.
    expect(pinStatusOf(tl, detail(NO_MEMORY_HEAD), "pin-1")).toEqual({ state: "pending" })
  })

  test("a detail's memory is not copied into the list's rows, and a pins hint reads that group only", () => {
    const state = groupsReducer(initialGroups, { type: "detail", botId: "voxloom", detail: detail(head({ pins: [{ pinId: "p", text: "t", addedSeq: 1, confirmedBy: { kind: "you" } }] })) })
    expect(state.details[G]!.memory.pins).toHaveLength(1)
    expect(JSON.stringify(state.list.rows)).not.toContain("pins")
    expect(groupReadsForHint({ botId: "voxloom", kind: "pins", groupId: G })).toEqual({ list: false, groupId: G })
    expect(groupReadsForHint({ botId: "voxloom", kind: "dream", agent: A1 })).toEqual({ list: false })
  })
})

describe("the timeline and the group view with pins", () => {
  const timeline = (tl: Timeline, d: GroupDetailView | undefined, pins?: PinActions) => renderToStaticMarkup(createElement(GroupTimeline, { timeline: tl, detail: d, iconOf, actions: { retry: noop, dismiss: noop, loadEarlier: noop }, ...(pins === undefined ? {} : { pins }) }))

  test("a waiting proposal is a row with the buttons at its place; a settled one is a quiet line", () => {
    const tl = apply({ type: "events", events: [proposed(3), proposed(4, "pin-2", "Use bun"), decided(5, "pin.added", "pin-1")] })
    const d = detail(head({ proposals: [{ pinId: "pin-2", text: "Use bun", proposer: A1, sources: 2, proposedSeq: 4 }] }))
    const html = timeline(tl, d, actions((id) => pinStatusOf(tl, d, id)))
    expect(html).toContain("Builder proposes to pin:")
    expect(html).toContain("Use bun")
    expect(html).toContain("Builder proposed to pin: “Release window is Wednesday”. Pinned by you.")
    expect(buttons(html).filter((label) => label !== "Show earlier messages")).toEqual(["Confirm", "Reject"])
  })

  const api = { post: async () => true, retry: async () => undefined, dismiss: noop, loadEarlier: async () => undefined, rename: async () => null, setRouting: async () => null, setWaitSeconds: async () => null, addAgent: async () => null, removeAgent: async () => null, deleteGroup: async () => null, decidePin: async () => null, removePin: async () => null }
  const view = (d: GroupDetailView | undefined, tl: Timeline | undefined = apply({ type: "events", events: [proposed(3)] })) => renderToStaticMarkup(createElement(GroupView, { summary: row(), detail: d, detailError: null, timeline: tl, agents: [agent("a1"), agent("a2")], api }))

  test("the header counts the pins; a pending proposal is in the timeline AND docked above the composer", () => {
    const html = view(detail(head({ pins: [{ pinId: "p0", text: "Old pin", addedSeq: 1, confirmedBy: { kind: "you" } }], proposals: [{ pinId: "pin-1", text: "Release window is Wednesday", proposer: A1, sources: 2, proposedSeq: 3 }] })))
    expect(html).toContain("Pinned 1")
    expect(html.match(/Builder proposes to pin:/gu)).toHaveLength(2)
    expect(html).toContain('aria-label="Pin proposals waiting for you (1)"')
    expect(html.indexOf("group-pin-dock")).toBeLessThan(html.indexOf('aria-label="Message"'))
  })

  test("an engine without group memory shows no Pinned button, no dock and no pin controls", () => {
    const html = view(detail(NO_MEMORY_HEAD))
    expect(html).not.toContain("Pinned")
    expect(html).not.toContain("group-pin-dock")
    expect(html).not.toContain("Confirm")
    expect(view(undefined)).not.toContain("Pinned")
  })
})
