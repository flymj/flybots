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

describe("Qoder run details", () => {
  test("groups alternating comments and tools once per turn, with the final replies visible", () => {
    const html = draw([
      user("u1", "First prompt"), agent("c1", "Searching now"), tool("t1", "Search"),
      agent("c2", "Checking sources"), tool("t2", "Read source"), agent("a1", "First final answer"), end("e1"),
      user("u2", "Second prompt"), tool("t3", "Read more"), agent("a2", "Second final answer"), end("e2"),
    ])
    const groups = html.split('<details class="step run-details">')
    expect(groups).toHaveLength(3)
    expect(groups[0]).toContain("First prompt")
    expect(groups[1]).toMatch(/Run details.*2 tool calls.*Searching now.*Search<.*Checking sources.*Read source.*<\/details><\/div><\/details>.*First final answer.*Second prompt/s)
    expect(groups[2]).toMatch(/Run details.*1 tool call.*Read more.*<\/details><\/div><\/details>.*Second final answer/s)
  })

  test("keeps pending approvals and failures outside the collapsed details", () => {
    const waiting = draw([user("u", "Run query"), agent("c", "Preparing query"), tool("t1", "Prepare"), tool("t2", "Run query", "waiting"), end("e", "requires_action")])
    expect(waiting).toMatch(/Run details.*Preparing query.*<\/details><\/div><\/details>.*Approval for Run query/s)
    const failed = draw([user("u", "Run query"), agent("c", "Preparing query"), tool("t", "Prepare", "failed"), end("e", "error")])
    expect(failed).toMatch(/Run details.*Preparing query.*<\/details><\/div><\/details>.*This turn failed/s)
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
    expect(plain).not.toContain("Run details")
    const streaming = draw([user("u", "Run query"), tool("t", "Query"), event("delta", "agent.message", { delta: { eventId: "evt_a", text: "Writing answer" } })])
    expect(streaming).toMatch(/Run details.*<\/details><\/div><\/details>.*Writing answer.*class="caret"/s)
  })
})
