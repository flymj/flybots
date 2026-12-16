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
import type { GroupAttachmentView } from "../src/shared/attachments.ts"
import type { ConversationTurn } from "../vendor/voxloom-agent-client/src/index.ts"

const AT = Date.UTC(2026, 11, 16, 6, 30)
const AT_LATER = Date.UTC(2026, 11, 16, 6, 35)
const timeWords = new Date(AT).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
const laterTimeWords = new Date(AT_LATER).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
const iso = new Date(AT).toISOString()
const fullTitle = new Date(AT).toLocaleString()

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
    expect(html).toContain(`title="${fullTitle}"`)
    expect(html).toContain(timeWords)
    expect(time).toBeLessThan(html.indexOf("done."))
  })

  test("no time is invented when the run has none, is still sending, or has an out-of-range timestamp", () => {
    const zeroHtml = draw(loaded([toTurnView(turn({}, { createdAt: 0 }))]))
    expect(zeroHtml).toContain('class="bubble user"')
    expect(zeroHtml).not.toContain("user-time")

    const sendingHtml = draw(chatReducer(emptyChat, { type: "sending", key: "local:1", input: "on its way" }))
    expect(sendingHtml).toContain('class="bubble user"')
    expect(sendingHtml).not.toContain("user-time")

    const overflowHtml = draw(loaded([toTurnView(turn({}, { createdAt: Number.MAX_SAFE_INTEGER }))]))
    expect(overflowHtml).toContain('class="bubble user"')
    expect(overflowHtml).not.toContain("user-time")
  })

  test("a queued message shows its own queued time", () => {
    const state = chatReducer(emptyChat, { type: "queued", id: "q1", input: "later please", at: AT })
    const html = draw(state)
    expect(html).toContain('class="bubble user queued"')
    expect(html).toContain('class="user-time muted"')
    expect(html).toContain(timeWords)
  })

  test("a steered message shows its own steer time", () => {
    const view = toTurnView(turn({ steers: [{ id: "st-1", text: "actually focus on tests", at: AT_LATER }] }))
    const html = draw(loaded([view]))
    expect(html).toContain("actually focus on tests")
    expect(html).toContain(timeWords)
    expect(html).toContain(laterTimeWords)
  })

  test("an attachment-only message still shows the time line under its attachments", () => {
    const view = { ...toTurnView(turn({ input: "" }, { input: "" })), images: [{ name: "diagram.png" }] }
    const html = draw(loaded([view]))
    expect(html).not.toContain('class="bubble user"')
    const attachment = html.indexOf("diagram.png")
    const time = html.indexOf('class="user-time muted"')
    expect(attachment).toBeGreaterThan(-1)
    expect(time).toBeGreaterThan(attachment)
    expect(html).toContain(timeWords)
  })

  test("routine and wake turns do not show a user time line", () => {
    const routineHtml = draw(loaded([toTurnView(turn({ origin: "routine" }))]))
    expect(routineHtml).not.toContain("user-time")

    const wakeHtml = draw(loaded([toTurnView(turn({ origin: "wake", wake: { kind: "background", title: "done" } }))]))
    expect(wakeHtml).not.toContain("user-time")
  })
})

const docAttachment: GroupAttachmentView = {
  handle: "a".repeat(64),
  kind: "file",
  name: "plan.pdf",
  mediaType: "application/pdf",
  size: 2048,
  typeWords: "PDF document",
}

const groupTimeline = (at: number, text = "hello group", attachments?: GroupAttachmentView[]): Timeline => ({
  ...emptyTimeline, loaded: true,
  items: [{ kind: "message", seq: 1, at, eventId: "evt-1", author: { kind: "you" }, text, mentions: [], ...(attachments === undefined ? {} : { attachments }) }],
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
    expect(html).toContain(`title="${fullTitle}"`)
    expect(html).toContain(timeWords)
  })

  test("no time line when the message has no time", () => {
    const html = drawGroup(groupTimeline(0))
    expect(html).toContain('class="bubble user"')
    expect(html).not.toContain("user-time")
  })

  test("a message with text and attachments places the time line after the attachments", () => {
    const html = drawGroup(groupTimeline(AT, "see attached", [docAttachment]))
    const bubble = html.indexOf('class="bubble user"')
    const attachment = html.indexOf("plan.pdf")
    const time = html.indexOf('class="user-time muted"')
    expect(bubble).toBeGreaterThan(-1)
    expect(attachment).toBeGreaterThan(bubble)
    expect(time).toBeGreaterThan(attachment)
  })

  test("an attachment-only message places the time line after the attachments", () => {
    const html = drawGroup(groupTimeline(AT, "", [docAttachment]))
    expect(html).not.toContain('class="bubble user"')
    const attachment = html.indexOf("plan.pdf")
    const time = html.indexOf('class="user-time muted"')
    expect(attachment).toBeGreaterThan(-1)
    expect(time).toBeGreaterThan(attachment)
  })

  test("a pending or queued group message shows its own time line under the bubble", () => {
    const tl: Timeline = {
      ...emptyTimeline,
      loaded: true,
      pending: [{ eventId: "evt-pending", text: "queued group note", mentions: [], at: AT, status: "queued" }],
    }
    const html = drawGroup(tl)
    const bubble = html.indexOf('class="bubble user"')
    const time = html.indexOf('class="user-time muted"')
    const state = html.indexOf('class="phase group-state')
    expect(bubble).toBeGreaterThan(-1)
    expect(time).toBeGreaterThan(bubble)
    expect(state).toBeGreaterThan(time)
    expect(html).toContain(timeWords)
  })
})
