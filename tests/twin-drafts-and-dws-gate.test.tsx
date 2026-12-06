import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { CHANNELS, parsers } from "../src/shared/ipc.ts"
import type { ApprovalView, TwinDraftViewModel } from "../src/shared/model.ts"
import { hintKindOf } from "../src/main/account-events.ts"
import { ApprovalCard } from "../src/renderer/components/ApprovalCard.tsx"
import { ApprovalDock } from "../src/renderer/components/ApprovalDock.tsx"
import { TwinDraftCard } from "../src/renderer/components/TwinDraftCard.tsx"
import { DingTalkDutyEditor } from "../src/renderer/components/DingTalkDutyEditor.tsx"
import { emptyChat } from "../src/renderer/state/chat.ts"
import { unreadTotal } from "../src/renderer/state/unread-total.ts"

const NOW = 1_700_000_000_000
const DIGEST = "a".repeat(64)

function sampleDraft(overrides: Partial<TwinDraftViewModel> = {}): TwinDraftViewModel {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    kind: "task",
    taskId: "22222222-2222-4222-8222-222222222222",
    twinId: "33333333-3333-4333-8333-333333333333",
    twinName: "SLA大屎",
    agentId: "agent-sla",
    agentName: "SLA大屎",
    groupId: "44444444-4444-4444-8444-444444444444",
    groupName: "BTV 1.5 Qwen掉卡问题",
    text: "已排查节点 07 显存 ECC 告警，建议先隔离节点再恢复任务。",
    digest: DIGEST,
    revision: 1,
    status: "awaiting_approval",
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    expiresAt: NOW + 3_600_000,
    ...overrides,
  }
}

describe("TwinDraftCard & ApprovalDock native digital twin approval UI", () => {
  test("renders pending draft with Approve, Edit & Send, and Reject actions in both compact and full modes", () => {
    const draft = sampleDraft()
    const compact = renderToStaticMarkup(createElement(TwinDraftCard, {
      draft, now: NOW, busy: false, compact: true, onDecide: async () => {},
    }))
    expect(compact).toContain("数字分身待审批")
    expect(compact).toContain("BTV 1.5 Qwen掉卡问题")
    expect(compact).toContain("SLA大屎")
    expect(compact).toContain("已排查节点 07 显存 ECC 告警")
    expect(compact).toContain("批准发送")
    expect(compact).toContain("修改后发送")
    expect(compact).toContain("拒绝")

    const full = renderToStaticMarkup(createElement(TwinDraftCard, {
      draft, now: NOW, busy: false, compact: false, onDecide: async () => {},
    }))
    expect(full).toContain("待你确认发送")
    expect(full).toContain("批准发送")
    expect(full).toContain("修改后发送")
    expect(full).toContain("拒绝")
  })

  test("docks pending twin drafts inside ApprovalDock above composer even when chat has no active turn approvals", () => {
    const draft = sampleDraft()
    const html = renderToStaticMarkup(createElement(ApprovalDock, {
      chat: emptyChat,
      now: NOW,
      busyKeys: new Set<string>(),
      turnActions: {} as never,
      twinDrafts: {
        drafts: [draft],
        busyIds: new Set<string>(),
        feedbackById: {},
        onDecide: async () => {},
      },
    }))
    expect(html).toContain("approval-dock")
    expect(html).toContain("数字分身待审批")
    expect(html).toContain("BTV 1.5 Qwen掉卡问题")
  })

  test("omits approval actions once a draft has expired or settled", () => {
    const expired = renderToStaticMarkup(createElement(TwinDraftCard, {
      draft: sampleDraft({ expiresAt: NOW - 1 }), now: NOW, busy: false, onDecide: async () => {},
    }))
    expect(expired).toContain("已过期")
    expect(expired).not.toContain("批准发送")

    const sent = renderToStaticMarkup(createElement(TwinDraftCard, {
      draft: sampleDraft({ status: "sent" }), now: NOW, busy: false, onDecide: async () => {},
    }))
    expect(sent).toContain("已发到钉钉群")
    expect(sent).not.toContain("批准发送")
  })
})

describe("ApprovalCard for physical DWS outbound gate", () => {
  test("renders dedicated DWS gate card without Always allow button", () => {
    const approval: ApprovalView = {
      approvalId: "ap-dws-1",
      consoleOnly: false,
      detail: {
        kind: "mcp_tool",
        agentName: "性能大屎",
        server: "dws",
        tool: "chat.message.send",
        args: "目标：cid123 · 内容：测试群发送 | dws chat message send --cid cid123 --text 测试群发送",
        level: "high",
        reason: "external_send",
      },
    }
    const compact = renderToStaticMarkup(createElement(ApprovalCard, {
      run: { approvals: [approval], status: "waiting_for_approval", revision: 1 },
      busy: false,
      compact: true,
      onNeedView: () => {},
      onDecide: async () => ({ consoleOnly: false }),
    }))
    expect(compact).toContain("DWS 发送门禁")
    expect(compact).toContain("批准发送")
    expect(compact).toContain("拒绝")
    expect(compact).toContain("cid123")
    expect(compact).toContain("测试群发送")
    expect(compact).not.toContain("Always allow")
  })
})

describe("IPC validators, account events, unread count, and duty editor copy", () => {
  test("validates twinDrafts IPC payloads strictly", () => {
    expect(parsers[CHANNELS.twinDraftsList]({ botId: "voxloom", status: "awaiting_approval" }))
      .toEqual({ botId: "voxloom", status: "awaiting_approval" })
    expect(() => parsers[CHANNELS.twinDraftsList]({ botId: "voxloom", status: "bogus" })).toThrow()

    expect(parsers[CHANNELS.twinDraftsDecide]({
      botId: "voxloom", draftId: "d1", revision: 1, digest: DIGEST, decision: "approve", text: "修改后的文案",
    })).toEqual({
      botId: "voxloom", draftId: "d1", revision: 1, digest: DIGEST, decision: "approve", text: "修改后的文案",
    })
    expect(() => parsers[CHANNELS.twinDraftsDecide]({
      botId: "voxloom", draftId: "d1", revision: 1, digest: "short", decision: "approve",
    })).toThrow()
    expect(() => parsers[CHANNELS.twinDraftsDecide]({
      botId: "voxloom", draftId: "d1", revision: 1, digest: DIGEST, decision: "approve", text: "   ",
    })).toThrow()
  })

  test("maps twin.draft SSE event to twin_drafts account hint and counts pending twin drafts in unreadTotal", () => {
    expect(hintKindOf({ type: "twin.draft", seq: 1, at: NOW, draftId: "d1", status: "awaiting_approval" })).toBe("twin_drafts")
    expect(unreadTotal({ unreadByBot: {}, groups: [], selectedGroupId: null, held: {}, pendingTwinDrafts: 2 })).toBe(2)
  })

  test("DingTalkDutyEditor directs users to Flybots native approval cards rather than VoxLoom Console", () => {
    const html = renderToStaticMarkup(createElement(DingTalkDutyEditor, {
      profileLabel: "Alibaba",
      busy: false,
      stale: false,
      group: {
        id: "g1", name: "测试群", enabled: true, revision: 1, instructions: "",
        aliasOverride: null, triggerAliases: [], defaultReceiver: true,
        replyMode: "approval", monitorEnabled: false, monitorAction: "owner",
        selfTriggerEnabled: false, hostExecutionAuthorized: true,
      },
      onSave: () => {},
    }))
    expect(html).toContain("Flybots")
    expect(html).not.toContain("前往 VoxLoom 控制台")
  })
})
