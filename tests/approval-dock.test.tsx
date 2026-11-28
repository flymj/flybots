// Component tests (JSX-importing): excluded from tsconfig.node.json (no DOM/jsx there); bun runs them directly.
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { ApprovalView, ChangeView, RunViewModel } from "../src/shared/model.ts"
import { ApprovalDock } from "../src/renderer/components/ApprovalDock.tsx"
import { Chat, type TurnActions } from "../src/renderer/components/Chat.tsx"
import type { ChangeCardActions } from "../src/renderer/components/ChangeCard.tsx"
import { changesReducer, initialChanges } from "../src/renderer/state/changes.ts"
import { chatReducer, emptyChat } from "../src/renderer/state/chat.ts"

const NOW = 100_000
const scope = { ownerAccountId: "o", agentId: "a1", agentName: "Ada", toolClass: "voxloom_admin.update_agent", label: "update an Agent" }
const change = (partial: Partial<ChangeView> = {}): ChangeView => ({
  changeId: "chg-1", affects: null, origin: "model", summary: "Rename the Agent to Ada", items: [{ label: "Name", action: "change", before: "A", after: "Ada" }], fields: [], tier: "confirm",
  state: "pending", digest: "d1", createdAt: 1_000, expiresAt: 601_000, undoable: false, undoneAt: null, outcome: null, ...partial,
})
const run = (partial: Partial<RunViewModel> = {}): RunViewModel => ({ runId: "r1", status: "completed", revision: 1, title: "", input: "hi", question: null, resultText: "Done.", approvals: [], cancellationRequested: false, conversation: "c1", createdAt: 1, changes: [], ...partial })
const approval = (partial: Partial<ApprovalView> = {}): ApprovalView => ({ approvalId: "ap1", target: "Run send_email on mail", effect: "Sends one email", consoleOnly: false, ...partial })
const chatOf = (r: RunViewModel) => chatReducer(emptyChat, { type: "history", turns: [{ input: "hi", run: r }] })
const changesOf = (...list: ChangeView[]) => changesReducer(initialChanges, { type: "seen", changes: list })
const noop = () => undefined
const cardActions = (secure: boolean): ChangeCardActions => ({ decide: noop, undo: noop, dismissNotice: noop, ...(secure ? { openSecure: noop } : {}) })
const turnActions = { loadApprovals: noop, decide: async () => ({ consoleOnly: false }) } as unknown as TurnActions
const dock = (r: RunViewModel, list: ChangeView[], secure = true, extra: { decidesApprovals?: boolean } = {}) =>
  renderToStaticMarkup(createElement(ApprovalDock, { chat: chatOf(r), now: NOW, busyKeys: new Set<string>(), turnActions, changes: { state: changesOf(...list), actions: cardActions(secure) }, ...extra }))
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1])

describe("approval dock", () => {
  test("renders nothing when nothing waits", () => {
    expect(dock(run(), [])).toBe("")
    expect(dock(run({ changes: [change({ state: "applied" })] }), [change({ state: "applied" })])).toBe("")
    expect(dock(run({ changes: [change({ state: "rejected" })] }), [change({ state: "rejected" })])).toBe("")
  })

  test("a confirm Change is one row with Approve and Reject, and no Always allow without an offer", () => {
    const c = change()
    const html = dock(run({ changes: [c] }), [c])
    expect(html).toContain("Rename the Agent to Ada")
    expect(html).toContain('data-change-id="chg-1"')
    expect(html).toContain('data-change-kind="confirm"')
    expect(buttons(html)).toEqual(["Approve", "Reject"])
    expect(html).not.toContain("Always allow")
    expect(html).toContain("Details")
    expect(html).not.toContain('class="card ')
  })

  test("a confirm Change with a standing offer also has Always allow", () => {
    const c = change({ standingEligible: true, standingScope: scope })
    expect(buttons(dock(run({ changes: [c] }), [c]))).toEqual(["Approve", "Reject", "Always allow"])
  })

  test("a needs-input Change offers the secure window only when it can be opened, and never Approve", () => {
    const c = change({ changeId: "chg-2", summary: "Add a provider key", fields: [{ name: "k", label: "API key", secret: true }] })
    const withSecure = dock(run({ changes: [c] }), [c], true)
    expect(withSecure).toContain('data-change-kind="needs_input"')
    expect(withSecure).toContain("Add a provider key")
    expect(buttons(withSecure)).toEqual(["Enter in secure window…", "Reject"])
    const without = dock(run({ changes: [c] }), [c], false)
    expect(buttons(without)).toEqual(["Reject"])
    expect(without).toContain("voxloom update")
  })

  test("a run waiting for approval shows Approve and Reject, and Always allow only for a standing offer", () => {
    const plain = run({ status: "waiting_for_approval", approvals: [approval()] })
    const html = dock(plain, [])
    expect(html).toContain("Run send_email on mail")
    expect(buttons(html)).toEqual(["Approve", "Reject"])
    const offered = run({ status: "waiting_for_approval", approvals: [approval({ standingEligible: true, standingScope: scope })] })
    expect(buttons(dock(offered, []))).toEqual(["Approve", "Reject", "Always allow"])
  })

  test("a bot whose approvals are decided on its own side gets no approval row", () => {
    expect(dock(run({ status: "waiting_for_approval", approvals: [approval()] }), [], true, { decidesApprovals: false })).toBe("")
  })

  test("several asks are counted", () => {
    const a = change(), b = change({ changeId: "chg-3", summary: "Second" })
    expect(dock(run({ changes: [a, b] }), [a, b])).toContain("2 things are waiting for you")
  })

  test("pending Changes stay hidden while the turn is still running so the Agent's explanation lands first", () => {
    const c = change({ changeId: "chg-live", summary: "Add MCP server coop", fields: [{ name: "header:PRIVATE-TOKEN", label: "请求头 PRIVATE-TOKEN", secret: true }] })
    expect(dock(run({ status: "running", resultText: null, changes: [c] }), [c])).toBe("")
    expect(dock(run({ status: "completed", resultText: "Paste only the 20-char token.", changes: [c] }), [c])).toContain("Add MCP server coop")
  })
})

describe("Chat with docked asks", () => {
  const render = (r: RunViewModel, list: ChangeView[]) =>
    renderToStaticMarkup(createElement(Chat, { chat: chatOf(r), agentName: "Ada", agentIcon: "indigo-orbit", status: null, busyKeys: new Set<string>(), actions: turnActions, asks: "docked", now: NOW, changes: { state: changesOf(...list), actions: cardActions(true) } } as never))

  test("pending Changes stay out of the chat while the turn is still running", () => {
    const c = change({ expiresAt: 0 })
    const html = render(run({ status: "running", resultText: null, changes: [c] }), [c])
    expect(html).not.toContain("Waiting for you below")
    expect(html).not.toContain("Rename the Agent to Ada")
  })

  test("pending Changes and approvals leave only a pointer in the history", () => {
    const c = change({ expiresAt: 0 }) // Chat reads the real clock: never expires
    const html = render(run({ status: "waiting_for_approval", approvals: [approval()], changes: [c] }), [c])
    expect(html).not.toContain("card change")
    expect(html).not.toContain("card approval")
    expect(html).not.toContain("Approve")
    expect(html).toContain("Waiting for you below")
    expect(html).toContain("Rename the Agent to Ada")
    expect(html).toContain("is waiting for your approval below")
  })

  test("after the decision the history shows the one-line trace, not a card", () => {
    const c = change({ state: "applied" })
    const html = render(run({ status: "completed", changes: [c] }), [c])
    expect(html).not.toContain("Waiting for you below")
    expect(html).not.toContain("card change")
  })
})
