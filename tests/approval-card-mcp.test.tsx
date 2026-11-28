import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ApprovalCard } from "../src/renderer/components/ApprovalCard.tsx"
import { applyEvent, chatReducer, emptyChat, type Turn } from "../src/renderer/state/chat.ts"
import type { ApprovalView, RunViewModel } from "../src/shared/model.ts"

const baseRun = (over: Partial<RunViewModel> = {}): RunViewModel => ({
  runId: "run-1",
  status: "running",
  revision: 1,
  question: null,
  resultText: null,
  cancellationRequested: false,
  approvals: [],
  ...over,
})

const mcpApproval: ApprovalView = {
  approvalId: "ap-mcp-1",
  revision: 1,
  consoleOnly: false,
  detail: {
    kind: "mcp_tool",
    agentName: "Coop Agent",
    server: "coop",
    tool: "update_work_item",
    args: '{"id":"87355426"}',
    level: "write",
  },
}

describe("MCP tool write approval in Flybots (no DingTalk)", () => {
  test("SSE status waiting_approval wakes approval dock and records approvalSignal; status running clears it", () => {
    let state = chatReducer(emptyChat, { type: "sending", key: "k1", input: "update coop item" })
    state = chatReducer(state, { type: "started", key: "k1", run: baseRun() })
    expect(state.turns[0]!.status).toBe("running")

    const waiting = applyEvent(state.turns[0]!, { readSeq: 5, at: 1000, event: { kind: "status", code: "waiting_approval" } })
    expect(waiting.status).toBe("waiting_approval")
    expect(waiting.approvalSignal).toBe(5)

    // A second concurrent write-tier MCP call increments approvalSignal so mounted ApprovalCard re-fetches.
    const waitingSecond = applyEvent(waiting, { readSeq: 6, at: 1001, event: { kind: "status", code: "waiting_approval" } })
    expect(waitingSecond.status).toBe("waiting_approval")
    expect(waitingSecond.approvalSignal).toBe(6)

    // Settling the approval emits status running and exits the waiting state.
    const resumed = applyEvent(waitingSecond, { readSeq: 7, at: 1002, event: { kind: "status", code: "running" } })
    expect(resumed.status).toBe("running")
  })

  test("ApprovalCard shows loading instead of the unsupported-version warning while run view is still stale running", () => {
    const staleHtml = renderToStaticMarkup(createElement(ApprovalCard, {
      compact: true,
      run: baseRun({ status: "running", approvals: [] }),
      busy: false,
      onNeedView: () => {},
      onDecide: async () => ({ consoleOnly: false }),
    }))
    expect(staleHtml).toContain("Loading the approval details")
    expect(staleHtml).not.toContain("This version of VoxLoom cannot accept")

    // Once getRun delivers the mcp_tool approval, the card renders Approve/Reject with tool & server details.
    const readyHtml = renderToStaticMarkup(createElement(ApprovalCard, {
      compact: true,
      run: baseRun({ status: "waiting_for_approval", approvals: [mcpApproval] }),
      busy: false,
      onNeedView: () => {},
      onDecide: async () => ({ consoleOnly: false }),
    }))
    expect(readyHtml).toContain("Coop Agent wants to run update_work_item on coop")
    expect(readyHtml).toContain("Approve")
    expect(readyHtml).toContain("Reject")
    expect(readyHtml).not.toContain("This version of VoxLoom cannot accept")
  })
})
