// Golden check-in regression suite (UI): DWS physical gate & tool-permission cards.
// Verifies that ApprovalCard and ApprovalDock never render "Always allow" for DWS outbound sends
// or external_send/destructive MCP approvals in either compact or full mode — even if a server
// erroneously attaches standingEligible + standingScope.
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ApprovalCard } from "../src/renderer/components/ApprovalCard.tsx"
import { ApprovalDock } from "../src/renderer/components/ApprovalDock.tsx"
import { approvalStandingOffer } from "../src/renderer/state/changes.ts"
import { chatReducer, emptyChat } from "../src/renderer/state/chat.ts"
import type { ApprovalView, RunViewModel } from "../src/shared/model.ts"

const scope = { ownerAccountId: "o", agentId: "a1", agentName: "SLA助手", toolClass: "mcp.dws.send", label: "DWS send" }

const dwsForgedStanding: ApprovalView = {
  approvalId: "ap-dws-forged",
  revision: 2,
  consoleOnly: false,
  standingEligible: true,
  standingScope: scope,
  detail: {
    kind: "mcp_tool",
    agentName: "SLA助手",
    server: "dws",
    tool: "chat.message.send",
    args: "目标：cid-999 · 内容：紧急通告",
    level: "high",
    reason: "external_send",
  },
}

const externalMailForgedStanding: ApprovalView = {
  approvalId: "ap-mail-forged",
  revision: 2,
  consoleOnly: false,
  standingEligible: true,
  standingScope: { ...scope, toolClass: "mcp.mail.send", label: "Send email" },
  detail: {
    kind: "mcp_tool",
    agentName: "助手",
    server: "mail",
    tool: "send_email",
    args: '{"to":"all@example.com"}',
    level: "high",
    reason: "external_send",
  },
}

const normalWriteStanding: ApprovalView = {
  approvalId: "ap-coop-write",
  revision: 2,
  consoleOnly: false,
  standingEligible: true,
  standingScope: { ...scope, toolClass: "mcp.coop.write", label: "Coop writes" },
  detail: {
    kind: "mcp_tool",
    agentName: "Coop助手",
    server: "coop",
    tool: "update_work_item",
    args: '{"id":"123"}',
    level: "write",
  },
}

describe("DWS & tool-permission UI check-in invariants", () => {
  test("approvalStandingOffer blocks DWS, external_send, and destructive MCP tools while keeping ordinary write tools", () => {
    expect(approvalStandingOffer(dwsForgedStanding)).toBeNull()
    expect(approvalStandingOffer(externalMailForgedStanding)).toBeNull()
    expect(approvalStandingOffer({
      ...normalWriteStanding,
      detail: { ...normalWriteStanding.detail!, kind: "mcp_tool", reason: "destructive" },
    })).toBeNull()
    expect(approvalStandingOffer(normalWriteStanding)).toEqual(normalWriteStanding.standingScope!)
  })

  test("ApprovalCard never renders Always allow for DWS gate in compact OR full mode, even with forged standing fields", () => {
    for (const compact of [true, false]) {
      const html = renderToStaticMarkup(createElement(ApprovalCard, {
        run: { status: "waiting_for_approval", revision: 2, approvals: [dwsForgedStanding] },
        busy: false,
        compact,
        onNeedView: () => {},
        onDecide: async () => ({ consoleOnly: false }),
      }))
      expect(html).toContain("批准发送")
      expect(html).toContain("拒绝")
      expect(html).not.toContain("Always allow")
      expect(html).not.toContain("always allow")
    }
  })

  test("ApprovalDock renders ordinary write MCP standing option, suppresses it for DWS/external_send", () => {
    const runOf = (approvals: ApprovalView[]): RunViewModel => ({
      runId: "r-perm", status: "waiting_for_approval", revision: 2, title: "", input: "go",
      question: null, resultText: null, approvals, cancellationRequested: false,
      conversation: "c1", createdAt: 1, changes: [],
    })
    const draw = (approvals: ApprovalView[]) => renderToStaticMarkup(createElement(ApprovalDock, {
      chat: chatReducer(emptyChat, { type: "history", turns: [{ input: "go", run: runOf(approvals) }] }),
      now: 1000,
      busyKeys: new Set<string>(),
      turnActions: { loadApprovals: () => {}, decide: async () => ({ consoleOnly: false }) } as never,
    }))

    expect(draw([dwsForgedStanding])).not.toContain("Always allow")
    expect(draw([externalMailForgedStanding])).not.toContain("Always allow")
    expect(draw([normalWriteStanding])).toContain("Always allow")
  })
})
