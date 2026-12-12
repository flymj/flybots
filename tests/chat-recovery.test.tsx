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
