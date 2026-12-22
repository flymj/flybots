import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ConversationView } from "../src/qca-ui/ConversationView.tsx"
import type { QcaBot, QcaEvent, QcaSession, QcaTool } from "../src/qca-ui/model.ts"
import { initialWorkspace, workspaceReducer, type WorkspaceApi } from "../src/qca-ui/useQcaWorkspace.ts"

const bot: QcaBot = {
  id: "qca-bot", name: "Research", region: "global", templateId: "tmpl_a", identityId: "idn_a", description: "", accent: "#a51e3a",
}
const session: QcaSession = { id: "sess_a", botId: bot.id, title: "", status: "idle", updatedAt: 1, preview: "", outcome: "unknown" }
const event = (id: string, type: string, data: Partial<QcaEvent> = {}): QcaEvent =>
  ({ id: "evt_" + id, sessionId: session.id, type, at: 1, ...data })
const agent = (id: string, text: string) => event(id, "agent.message", { text })
const user = (id: string, text: string) => event(id, "user.message", { text })
const tool = (id: string, name: string, status: QcaTool["status"] = "done") =>
  event(id, "agent.tool_use", { tool: { toolUseId: id, name, kind: "builtin", status, input: {} } })
const end = (id: string, stopReason = "end_turn") => event(id, "session.status_idle", { stopReason })

function draw(events: QcaEvent[]): string {
  const state = workspaceReducer({ ...initialWorkspace, selectedSessionId: session.id }, { type: "history", sessionId: session.id, session, events })
  const noop = () => {}
  const api: WorkspaceApi = {
    state, dispatch: noop, refreshCatalog: noop, reloadSessions: noop, send: noop, confirm: noop, cancel: noop,
    createSession: noop, createBot: noop, connect: noop, disconnect: noop, reloadCredentials: noop,
    registerNotifications: noop, unregisterNotifications: noop,
  }
  return renderToStaticMarkup(<ConversationView api={api} bot={bot} layout="phone" onBack={noop} onToggleInspector={noop} />)
}

describe("Qoder turn shape", () => {
  const process = (html: string) => html.split('<div class="turn-process"')

  test("each completed turn folds its prose and tools to one line above the final reply", () => {
    const html = draw([
      user("u1", "First prompt"), agent("c1", "Searching now"), tool("t1", "Search"),
      agent("c2", "Checking sources"), tool("t2", "Read source"), agent("a1", "First final answer"), end("e1"),
      user("u2", "Second prompt"), tool("t3", "Read more"), agent("a2", "Second final answer"), end("e2"),
    ])
    expect(html.match(/<button type="button" class="process-head" aria-expanded="false">/g)).toHaveLength(2)
    const turns = process(html)
    expect(turns).toHaveLength(3)
    expect(turns[0]).toMatch(/First prompt.*2 steps/s)
    expect(turns[1]).toMatch(/^ hidden="">.*Searching now.*Search<.*Checking sources.*Read source.*First final answer.*Second prompt.*1 step</s)
    expect(turns[2]).toMatch(/^ hidden="">.*Read more.*Second final answer/s)
    expect(html).not.toContain("live-line")
    expect(html).not.toContain("role=\"status\"")
  })

  test("while it works: the prose as normal text, one activity line, tools behind it", () => {
    const html = draw([user("u", "Run query"), agent("c", "Preparing the query."), tool("t1", "Prepare"), tool("t2", "Query", "running")])
    expect(html).toContain("Preparing the query.")
    expect(html.match(/class="live-line" role="status"/g)).toHaveLength(1)
    expect(html).toContain("Running Query…")
    expect(html).toMatch(/aria-expanded="false">.*Steps<\/button>/s)
    // The prose is visible; both tool rows are not.
    expect(html.match(/<div hidden="">/g)).toHaveLength(2)
    expect(html).not.toContain('<div class="turn-process" hidden="">')
  })

  test("failed, cancelled and unanswered turns stay open", () => {
    for (const events of [
      [user("u", "Run"), agent("c", "Preparing query"), tool("t", "Prepare", "failed"), agent("a", "It broke"), end("e", "error")],
      [user("u", "Run"), agent("c", "Preparing query"), tool("t", "Prepare"), agent("a", "So far"), end("e", "cancelled")],
      [user("u", "Run"), agent("c", "Preparing query"), tool("t", "Prepare"), end("e")],
    ]) {
      const html = draw(events)
      expect(html).not.toContain('hidden=""')
      expect(html).toContain("Preparing query")
    }
  })

  test("an earlier turn whose end was a failure stays open after a later one completed", () => {
    const html = draw([
      user("u1", "First"), tool("t1", "Prepare", "failed"), agent("a1", "Gave up"), end("e1", "error"),
      user("u2", "Second"), tool("t2", "Search"), agent("a2", "Done"), end("e2"),
    ])
    const turns = process(html)
    expect(turns[1]).not.toMatch(/^ hidden/)
    expect(turns[1]!.split("Second")[0]).not.toContain('<div hidden="">')
    expect(turns[2]).toMatch(/^ hidden=""/)
  })

  test("approvals, blocked tools and unrecovered failures are never inside the fold", () => {
    const waiting = draw([user("u", "Run query"), agent("c", "Preparing query"), tool("t1", "Prepare"), tool("t2", "Run query", "waiting"), end("e", "requires_action")])
    expect(waiting).toContain("Preparing query")
    expect(waiting).toContain("Approval for Run query")
    expect(waiting).not.toContain("live-line")
    const failed = draw([user("u", "Run query"), tool("t1", "Upload", "failed"), tool("t2", "Search", "failed"), tool("t3", "Search"), agent("a", "Uploaded nothing."), end("e")])
    // The upload never succeeded: it shows. The search was made good: it folds.
    expect(failed).toMatch(/<div class="turn-process"><div><details class="step state-failed">.*?Upload.*?<\/details><\/div><div hidden="">/s)
    expect(failed).toContain("2 failed")
  })

  test("a long tool input can be inspected before deciding and a long result can be expanded", () => {
    const input = { command: "a".repeat(2100) + "end of input" }
    const waiting = draw([user("u", "Review"), event("t", "agent.tool_use", {
      tool: { toolUseId: "t", kind: "builtin", name: "Review", status: "waiting", input },
    }), end("e", "requires_action")])
    expect(waiting).toMatch(/Approval for Review.*Show full input.*Allow</s)
    expect(waiting).not.toContain("end of input")
    const done = draw([event("t", "agent.tool_use", {
      tool: { toolUseId: "t", kind: "builtin", name: "Review", status: "done", input, result: "b".repeat(2100) },
    }), end("e")])
    expect(done).toMatch(/Show full input.*Show full result/s)
  })

  test("renders native image handles in both bubbles after a history reload", () => {
    const image = { id: "a".repeat(64), width: 240, height: 180 }
    const html = draw([
      event("u", "user.message", { images: [image] }),
      event("a", "agent.message", { text: "Diagram", images: [image] }),
    ])
    expect(html.split('src="flybots-preview://image/' + image.id + '"')).toHaveLength(3)
    expect(html).toContain('alt="Attached image"')
    expect(html).toContain('alt="Agent image"')
    expect(html).toContain('aria-label="View Attached image"')
    expect(html).toContain('aria-label="View Agent image"')
    const invalid = draw([event("u", "user.message", { images: [{ ...image, id: "../other" }] })])
    expect(invalid).not.toContain("flybots-preview:")
    expect(invalid).not.toContain("qca-image-button")
  })

  test("shows plain replies and the current streaming reply directly", () => {
    const plain = draw([user("u", "Hello"), agent("a", "Hi"), end("e")])
    expect(plain).toContain("Hi")
    expect(plain).not.toContain("process-head")
    const streaming = draw([user("u", "Run query"), tool("t", "Query"), event("delta", "agent.message", { delta: { eventId: "evt_a", text: "Writing answer" } })])
    expect(streaming).toMatch(/Writing answer.*class="caret".*class="live-line" role="status">Writing the reply…/s)
  })
})
