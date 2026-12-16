// The time a person spoke: a small muted line under each of their own bubbles (single chat and group),
// from the message's own timestamp; nothing is drawn when the time is unknown.
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Chat, type TurnActions } from "../src/renderer/components/Chat.tsx"
import { GroupTimeline } from "../src/renderer/components/GroupTimeline.tsx"
import { chatReducer, emptyChat, type ChatState } from "../src/renderer/state/chat.ts"
import { emptyTimeline, type GroupTimeline as Timeline } from "../src/renderer/state/groups.ts"
import { toTurnView } from "../src/main/project.ts"
import { builtinAgentIcon } from "../src/shared/agent-icons.ts"
import type { ConversationTurn } from "../vendor/voxloom-agent-client/src/index.ts"

const AT = Date.UTC(2026, 11, 16, 6, 30)
const timeWords = new Date(AT).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
const iso = new Date(AT).toISOString()

const sdkRun = (extra: Record<string, unknown> = {}) => ({
  taskId: "run-t1", status: "completed", revision: 3, title: "t", input: "hello there", agent: { ref: "o/a", ownerAccountId: "o", agentId: "a", revision: 1 }, createdAt: AT, revokedAt: null, question: null,
  result: { text: "done.", completedAt: AT + 1000 }, attention: null, attentionSource: null, team: null, collaboration: null, approvals: [], selfApprovals: [], mcpApprovals: [],
  cancellationRequested: false, conversation: "conv-1", ...extra,
})
const turn = (extra: Record<string, unknown> = {}, run: Record<string, unknown> = {}): ConversationTurn =>
  ({ input: "hello there", run: sdkRun(run), ...extra }) as unknown as ConversationTurn
const loaded = (turns: ReturnType<typeof toTurnView>[]): ChatState => chatReducer(emptyChat, { type: "history", turns })
const actions: TurnActions = { reply: async () => false, loadApprovals: () => undefined, decide: async () => ({ consoleOnly: false }), reload: () => undefined, openInFlybots: () => undefined }
const draw = (chat: ChatState): string => renderToStaticMarkup(<Chat chat={chat} agentName="Helper" agentIcon={builtinAgentIcon(undefined, "o/a")} status={null} busyKeys={new Set()} actions={actions} />)

describe("the time under my own message in a chat", () => {
  test("a small muted time line sits right under the user bubble, from the run's createdAt", () => {
    const html = draw(loaded([toTurnView(turn())]))
    const bubble = html.indexOf('class="bubble user"')
    expect(bubble).toBeGreaterThan(-1)
    const time = html.indexOf('class="user-time muted"')
    expect(time).toBeGreaterThan(bubble)
    expect(html).toContain(`dateTime="${iso}"`)
    expect(html).toContain(timeWords)
    expect(time).toBeLessThan(html.indexOf("done."))
  })

  test("no time is invented when the run has none", () => {
    const html = draw(loaded([toTurnView(turn({}, { createdAt: 0 }))]))
    expect(html).toContain('class="bubble user"')
    expect(html).not.toContain("user-time")
  })

  test("a queued message shows its own queued time", () => {
    const state = chatReducer(emptyChat, { type: "queued", id: "q1", input: "later please", at: AT })
    const html = draw(state)
    expect(html).toContain('class="bubble user queued"')
    expect(html).toContain('class="user-time muted"')
    expect(html).toContain(timeWords)
  })
})

const groupTimeline = (at: number): Timeline => ({
  ...emptyTimeline, loaded: true,
  items: [{ kind: "message", seq: 1, at, eventId: "evt-1", author: { kind: "you" }, text: "hello group", mentions: [] }],
})
const drawGroup = (tl: Timeline): string => renderToStaticMarkup(createElement(GroupTimeline, {
  timeline: tl, detail: undefined, iconOf: () => builtinAgentIcon(undefined, "o/a"),
  actions: { retry: () => undefined, dismiss: () => undefined, loadEarlier: () => undefined },
}))

describe("the time under my own message in a group", () => {
  test("a small muted time line under my bubble, from the message's own at", () => {
    const html = drawGroup(groupTimeline(AT))
    const bubble = html.indexOf('class="bubble user"')
    expect(bubble).toBeGreaterThan(-1)
    const time = html.indexOf('class="user-time muted"')
    expect(time).toBeGreaterThan(bubble)
    expect(html).toContain(`dateTime="${iso}"`)
    expect(html).toContain(timeWords)
  })

  test("no time line when the message has no time", () => {
    const html = drawGroup(groupTimeline(0))
    expect(html).toContain('class="bubble user"')
    expect(html).not.toContain("user-time")
  })
})