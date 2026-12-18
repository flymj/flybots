import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { Chat, type TurnActions } from "../src/renderer/components/Chat.tsx"
import { builtinAgentIcon } from "../src/shared/agent-icons.ts"
import { chatReducer, emptyChat, type ChatState } from "../src/renderer/state/chat.ts"

const actions: TurnActions = {
  reply: async () => false, loadApprovals: () => undefined, decide: async () => ({ consoleOnly: false }),
  reload: () => undefined, openInFlybots: () => undefined,
}

const draw = (chat: ChatState, readOnly = false) => renderToStaticMarkup(
  <Chat chat={chat} readOnly={readOnly} agentName="Helper" agentIcon={builtinAgentIcon(undefined, "o/a")} status={null}
    busyKeys={new Set()} actions={actions} onQueuedAction={() => undefined} />
)

test("history distinguishes loading, a retryable failure and a genuinely empty conversation", () => {
  const request = Symbol()
  const loading = chatReducer(emptyChat, { type: "history_started", request })
  expect(draw(loading)).toContain("Loading conversation")
  expect(draw(loading)).not.toContain("Ask Helper anything")
  const failed = chatReducer(loading, { type: "history_failed", request, error: { code: "unavailable", message: "Server disconnected." } })
  const html = draw(failed)
  expect(html).toContain("Server disconnected.")
  expect(html).toContain("Retry history")
  expect(html).not.toContain("Ask Helper anything")
  const unsupported = chatReducer(loading, { type: "history_failed", request, error: { code: "unsupported", message: "No history here." } })
  expect(draw(unsupported)).not.toContain("Retry history")
  const loaded = chatReducer(loading, { type: "history", request, turns: [] })
  expect(draw(loaded)).toContain("Ask Helper anything")
  expect(draw(loaded)).toContain("for a new line")
  expect(draw(loaded, true)).not.toContain("to send")
  expect(draw(loaded, true)).toContain("earlier conversation")
})

test("approvals show one copy during handoff and keep recovery actions in this chat on failure", () => {
  const input = "queued message"
  const queued = chatReducer(emptyChat, { type: "queued", id: "1", input, at: 1 })
  const sent = chatReducer(queued, { type: "queue_status", id: "1", status: "sending" })
  const starting = chatReducer(sent, { type: "sending", key: "k1", input })
  expect(draw(starting).match(/queued message/g)).toHaveLength(1)
  const failed = chatReducer(sent, { type: "queue_status", id: "1", status: "failed" })
  const html = draw(failed)
  expect(html).toContain(input)
  expect(html).toContain("Retry")
  expect(html).toContain("Remove from queue")
  expect(html).not.toContain("Ask Helper anything")
})

test("transient stream drops show quiet reconnecting status, resume on stream_retry, and clear error on live events", () => {
  const baseRun = {
    runId: "r1", status: "running", revision: 1, title: "hi", input: "hi", question: null,
    resultText: null, completedAt: null, createdAt: 1, conversationId: "c1", cancellationRequested: false,
    approvals: [], changes: [],
  }
  let chat = chatReducer(emptyChat, { type: "sending", key: "k1", input: "hi" })
  chat = chatReducer(chat, { type: "started", key: "k1", run: baseRun })
  chat = chatReducer(chat, { type: "end", runId: "r1", run: null, error: { code: "unavailable", message: "socket reset" } })
  chat = chatReducer(chat, { type: "stream_reconnecting", runId: "r1" })

  // While auto-reconnecting, show a quiet status instead of the jarring role="alert" warning.
  const reconnectingHtml = draw(chat)
  expect(reconnectingHtml).toContain("Reconnecting to live updates")
  expect(reconnectingHtml).not.toContain("Lost the connection to this run")

  // stream_retry re-enables stream following; incoming event clears streamError and streamReconnecting.
  chat = chatReducer(chat, { type: "stream_retry", runId: "r1" })
  expect(chat.turns[0]?.streamEnded).toBe(false)
  expect(chat.turns[0]?.streamReconnecting).toBe(true)

  chat = chatReducer(chat, {
    type: "event",
    runId: "r1",
    event: { readSeq: 1, at: 2, event: { kind: "body.commit", outputId: "o1", text: "All good" } },
  })
  expect(chat.turns[0]?.streamError).toBeNull()
  expect(chat.turns[0]?.streamReconnecting).toBeUndefined()
  const liveHtml = draw(chat)
  expect(liveHtml).toContain("All good")
  expect(liveHtml).not.toContain("Reconnecting to live updates")
  expect(liveHtml).not.toContain("Lost the connection to this run")
})
