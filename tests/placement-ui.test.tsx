// The cards for a proposal that names a machine (renderToStaticMarkup): ChangeCard compact and full, the Changes inbox, ApprovalCard for an
// agent_create self approval, and the reducer's word for "Created on <machine>". JSX-importing; bun runs it directly.
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { ApprovalView, BotView, ChangeView, PlacementView } from "../src/shared/model.ts"
import { ApprovalCard } from "../src/renderer/components/ApprovalCard.tsx"
import { ChangeCard, type ChangeCardActions } from "../src/renderer/components/ChangeCard.tsx"
import { ChangesView } from "../src/renderer/components/ChangesView.tsx"
import { changesReducer, initialChanges, placementChoice, placementSentence } from "../src/renderer/state/changes.ts"

const NOW = 100_000
const noop = () => undefined
const DEV: PlacementView = { name: "devbox", target: { botId: "dev", name: "Devbox" } }
const change = (placement?: PlacementView, partial: Partial<ChangeView> = {}): ChangeView => ({
  changeId: "p1", affects: "agents", origin: "model", summary: "Create the Agent Scout", items: [{ label: "名称", action: "add", before: "", after: "Scout" }], fields: [], tier: "confirm",
  state: "pending", digest: "d1", createdAt: 1_000, expiresAt: 601_000, undoable: false, undoneAt: null, outcome: null, standingEligible: true,
  standingScope: { ownerAccountId: "o", agentId: "a", agentName: "Ada", toolClass: "voxloom_admin.create_agent", label: "create an Agent" },
  ...(placement === undefined ? {} : { placement }), ...partial,
})
const actions = (extra: Partial<ChangeCardActions> = {}): ChangeCardActions => ({ decide: noop, undo: noop, dismissNotice: noop, ...extra })
const card = (c: ChangeView, props: { compact?: boolean; agentName?: string } = {}) =>
  renderToStaticMarkup(createElement(ChangeCard, { entry: { change: c, busy: null, notice: null }, now: NOW, actions: actions(props.agentName === undefined ? {} : { agentName: props.agentName }), ...(props.compact === undefined ? {} : { compact: props.compact }) }))
const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]!)

describe("placement choice and sentences", () => {
  test("only another machine or an unknown one changes the card; here and absent are the ordinary card", () => {
    expect(placementChoice(undefined)).toBeNull()
    expect(placementChoice({ name: "Desktop", target: "here" })).toBeNull()
    expect(placementChoice(DEV)).toEqual({ kind: "there", machine: "Devbox" })
    expect(placementChoice({ name: "Mars", target: "unknown" })).toEqual({ kind: "unknown", name: "Mars" })
    expect(placementSentence({ kind: "there", machine: "Devbox" }, "Ada")).toBe("Ada asked to create this Agent on Devbox.")
    expect(placementSentence({ kind: "there", machine: "Devbox" })).toBe("The Agent asked to create this Agent on Devbox.")
    expect(placementSentence({ kind: "unknown", name: "Mars" }, "Ada")).toContain("Flybots runs no machine by that name")
  })
})

describe("ChangeCard for a proposal that names a machine", () => {
  for (const compact of [true, false]) {
    const where = compact ? "compact (the dock)" : "full (chat and the inbox)"
    test(`${where}: another machine: the primary action is Create on <machine>, with Create here instead and Reject, and no Approve or Always allow`, () => {
      const html = card(change(DEV), { compact, agentName: "Ada" })
      expect(html).toContain("Ada asked to create this Agent on Devbox.")
      expect(buttons(html)).toEqual(expect.arrayContaining(["Create on Devbox", "Create here instead", "Reject"]))
      expect(html).toMatch(/<button class="primary"[^>]*>Create on Devbox<\/button>/)
      expect(buttons(html)).not.toContain("Approve")
      expect(html).not.toContain("Always allow")
      expect(html).not.toContain("always allow")
    })
    test(`${where}: an unknown machine says so and offers Create here instead and Reject only`, () => {
      const html = card(change({ name: "Mars", target: "unknown" }), { compact })
      expect(html).toContain("Flybots runs no machine by that name")
      expect(html).toContain("“Mars”")
      expect(buttons(html).filter((b) => /^(Create|Approve|Reject)/.test(b))).toEqual(["Create here instead", "Reject"])
    })
    test(`${where}: here, or no placement, is the ordinary card`, () => {
      for (const c of [change({ name: "Desktop", target: "here" }), change()]) {
        const html = card(c, { compact })
        expect(buttons(html)).toContain("Approve")
        expect(html).not.toContain("asked to create this Agent")
        expect(html).not.toContain("Create on")
      }
    })
  }
  test("the buttons decide with where: there, here, and a plain reject", () => {
    const calls: unknown[][] = []
    const element = ChangeCard({ entry: { change: change(DEV), busy: null, notice: null }, now: NOW, actions: actions({ decide: (...args) => { calls.push(args.slice(1)) } }) })
    const found: Array<{ label: string; onClick: () => void }> = []
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (typeof node !== "object" || node === null) return
      const el = node as { type?: unknown; props?: { children?: unknown; onClick?: () => void } }
      if (typeof el.type === "function") { try { walk((el.type as (p: unknown) => unknown)(el.props)) } catch { /* hooks: not needed here */ } return }
      if (el.type === "button" && el.props?.onClick !== undefined) found.push({ label: String([el.props.children].flat().join("")), onClick: el.props.onClick })
      walk(el.props?.children)
    }
    walk(element)
    for (const button of found) button.onClick()
    expect(calls).toContainEqual(["approve", "there"])
    expect(calls).toContainEqual(["approve", "here"])
    expect(calls).toContainEqual(["reject"])
  })
  test("while a decision is running the buttons are disabled and say Creating", () => {
    const html = renderToStaticMarkup(createElement(ChangeCard, { entry: { change: change(DEV), busy: "approve", notice: null }, now: NOW, actions: actions() }))
    expect(html).toContain("Creating…")
    expect(html.match(/<button[^>]*disabled/g)?.length).toBeGreaterThanOrEqual(3)
  })
  test("the Changes inbox draws the same card", () => {
    const state = changesReducer(initialChanges, { type: "seen", changes: [change(DEV, { expiresAt: Date.now() + 600_000 })] })
    const bot = { id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: { changes: true } } as unknown as BotView
    const html = renderToStaticMarkup(createElement(ChangesView, { bot, changes: { ...state, inboxStatus: "ready" }, actions: actions(), onRefresh: noop, onClearSettled: noop }))
    expect(html).toContain("The Agent asked to create this Agent on Devbox.")
    expect(html).toContain("Create on Devbox")
  })
})

describe("ApprovalCard for an agent_create self approval", () => {
  const item = (placement?: PlacementView, partial: Partial<ApprovalView> = {}): ApprovalView => ({
    approvalId: "p1", target: "Create the Agent Scout", consoleOnly: false, revision: 3,
    detail: { kind: "agent_create", items: [{ label: "名称", action: "add", before: "", after: "Scout" }], expiresAt: 600_000 }, standingEligible: true,
    standingScope: { ownerAccountId: "o", agentId: "a", agentName: "Ada", toolClass: "voxloom_admin.create_agent", label: "create an Agent" }, ...(placement === undefined ? {} : { placement }), ...partial,
  })
  const run = (a: ApprovalView) => ({ runId: "r1", status: "waiting_approval", revision: 1, title: "", input: "", question: null, resultText: null, approvals: [a], cancellationRequested: false, conversation: null, createdAt: 1, changes: [] })
  const html = (a: ApprovalView, compact: boolean) => renderToStaticMarkup(createElement(ApprovalCard, { run: run(a) as never, busy: false, onNeedView: noop, onDecide: async () => ({ consoleOnly: false }), compact, agentName: "Ada" }))
  for (const compact of [true, false]) {
    test(`${compact ? "compact" : "full"}: another machine offers Create on <machine>, Create here instead and Reject`, () => {
      const out = html(item(DEV), compact)
      expect(out).toContain("Ada asked to create this Agent on Devbox.")
      expect(buttons(out)).toEqual(expect.arrayContaining(["Create on Devbox", "Create here instead", "Reject"]))
      expect(buttons(out)).not.toContain("Approve")
      expect(out).not.toContain("Always allow")
      expect(out).not.toContain("always allow")
    })
    test(`${compact ? "compact" : "full"}: unknown machine: Create here instead and Reject; here or none: Approve as before`, () => {
      const unknown = html(item({ name: "Mars", target: "unknown" }), compact)
      expect(unknown).toContain("Flybots runs no machine by that name")
      expect(buttons(unknown).filter((b) => /^(Create|Approve|Reject)/.test(b))).toEqual(["Create here instead", "Reject"])
      for (const a of [item({ name: "Desktop", target: "here" }), item()]) {
        const out = html(a, compact)
        expect(buttons(out)).toContain("Approve")
        expect(out).not.toContain("asked to create this Agent")
      }
    })
  }
})

describe("what the card says after Create on <machine>", () => {
  const agent = { ref: "o/a2", ownerAccountId: "o", agentId: "a2", name: "Scout" }
  test("created and rejected: Created on <machine>; created but not rejected: says what is left; the entry holds the proposal as it stands", () => {
    const start = changesReducer(initialChanges, { type: "seen", changes: [change(DEV)] })
    const busy = changesReducer(start, { type: "busy", id: "p1", action: "approve" })
    const done = changesReducer(busy, { type: "outcome", id: "p1", outcome: { status: "placed", placed: { botId: "dev", machine: "Devbox", agent, rejected: true }, change: change(DEV, { state: "rejected" }) } })
    expect(done.entries.p1).toMatchObject({ busy: null, change: { state: "rejected" }, notice: { kind: "placed", text: expect.stringContaining("Created on Devbox") } })
    const half = changesReducer(busy, { type: "outcome", id: "p1", outcome: { status: "placed", placed: { botId: "dev", machine: "Devbox", agent, rejected: false, message: "reject it" }, change: change(DEV) } })
    expect(half.entries.p1).toMatchObject({ change: { state: "pending" }, notice: { kind: "placed_incomplete", text: "reject it" } })
  })
})
