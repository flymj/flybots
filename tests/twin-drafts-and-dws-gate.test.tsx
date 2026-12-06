import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { chromium } from "playwright-core"
import { CHANNELS, parsers } from "../src/shared/ipc.ts"
import type { ApprovalView, TwinDraftViewModel } from "../src/shared/model.ts"
import { hintKindOf } from "../src/main/account-events.ts"
import { ApprovalCard } from "../src/renderer/components/ApprovalCard.tsx"
import { ApprovalDock } from "../src/renderer/components/ApprovalDock.tsx"
import { TwinDraftCard } from "../src/renderer/components/TwinDraftCard.tsx"
import { DingTalkDutyEditor, dutySummary } from "../src/renderer/components/DingTalkDutyEditor.tsx"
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

  test("renders a single quiet background-activity line in ApprovalDock while a digital twin is working in approval mode", () => {
    const html = renderToStaticMarkup(createElement(ApprovalDock, {
      chat: emptyChat,
      now: NOW,
      busyKeys: new Set<string>(),
      turnActions: {} as never,
      twinDrafts: {
        drafts: [],
        active: [{
          taskId: "t-active-1",
          twinId: "twin-1",
          twinName: "SLA大屎",
          agentId: "agent-sla",
          agentName: "SLA大屎",
          groupId: "g-1",
          groupName: "flyclaw通信群",
          replyMode: "approval",
          stage: "正在查阅相关消息与资料…",
          startedAt: NOW - 8_000,
        }],
        busyIds: new Set<string>(),
        feedbackById: {},
        onDecide: async () => {},
      },
    }))
    expect(html).toContain("twin-active-line")
    expect(html).toContain("数字分身正在后台处理「flyclaw通信群」的消息 · 正在查阅相关消息与资料…")
    expect(html).not.toContain("Waiting for you")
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
      onClose: () => {},
    }))
    expect(html).toContain("Flybots")
    expect(html).not.toContain("前往 VoxLoom 控制台")
  })

  test("DingTalkDutyEditor immediately exposes trigger-keyword input and host-execution authorization without hidden details when defaults are empty", () => {
    const unauthorizedGroup = {
      id: "g2", name: "flyclaw通信群", enabled: true, revision: 4, instructions: "负责对于SLA的情况做回答。",
      aliasOverride: null, triggerAliases: [], defaultReceiver: true,
      replyMode: "approval" as const, monitorEnabled: true, monitorAction: "prompt" as const,
      selfTriggerEnabled: true, hostExecutionAuthorized: false,
    }
    const summary = dutySummary(unauthorizedGroup)
    expect(summary).toContain("未授权工作环境（暂不响应）")

    const html = renderToStaticMarkup(createElement(DingTalkDutyEditor, {
      profileLabel: "Alibaba",
      busy: false,
      stale: false,
      group: unauthorizedGroup,
      onSave: () => {},
      onClose: () => {},
    }))
    // Trigger keyword input must be visible immediately (not hidden behind an unchecked "沿用分身默认触发词" box).
    expect(html).toContain("<span>触发词</span><input")
    expect(html).not.toContain("沿用分身默认触发词")
    // Host authorization checkbox must be visibly highlighted outside collapsed <details>.
    expect(html).toContain("duty-auth-box is-required")
    expect(html).toContain("允许访问此 Agent 的本地工作环境")
    expect(html).not.toContain("<details>")

    // Summary surfaces configured trigger aliases with @ prefix.
    const configuredSummary = dutySummary({
      ...unauthorizedGroup,
      hostExecutionAuthorized: true,
      aliasOverride: ["SLA", "SLA大屎"],
      triggerAliases: ["SLA", "SLA大屎"],
    })
    expect(configuredSummary).not.toContain("未授权工作环境")
    expect(configuredSummary).toContain("触发词：@SLA、@SLA大屎")

    // When twin-level default aliases exist, the inherit checkbox shows them clearly.
    const inheritedHtml = renderToStaticMarkup(createElement(DingTalkDutyEditor, {
      profileLabel: "Alibaba",
      busy: false,
      stale: false,
      group: {
        ...unauthorizedGroup,
        aliasOverride: null,
        triggerAliases: ["小飞"],
        hostExecutionAuthorized: true,
      },
      onSave: () => {},
      onClose: () => {},
    }))
    expect(inheritedHtml).toContain("沿用分身默认触发词（当前：小飞）")
  })
})

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)
const browserTest = existsSync(executablePath) ? test : test.skip

describe("DingTalkDutyEditor interactive trigger-keyword and authorization workflow", () => {
  browserTest("typing keywords (even with leading @) and authorizing host execution works in one step without hidden toggles", async () => {
    const built = await Bun.build({
      entrypoints: [import.meta.path],
      plugins: [{
        name: "duty-editor-interactive-test",
        setup(build) {
          build.onLoad({ filter: /twin-drafts-and-dws-gate\.test\.tsx$/ }, () => ({
            loader: "tsx",
            contents: `
              import { createRoot } from "react-dom/client"
              import { DingTalkDutyEditor } from "../src/renderer/components/DingTalkDutyEditor.tsx"
              window.saved = []
              const group = {
                id: "g2", name: "flyclaw通信群", enabled: true, revision: 4,
                instructions: "负责对于SLA的情况做回答。",
                aliasOverride: null, triggerAliases: [], defaultReceiver: true,
                replyMode: "approval", monitorEnabled: true, monitorAction: "prompt",
                selfTriggerEnabled: true, hostExecutionAuthorized: false,
              }
              const root = createRoot(document.getElementById("root"))
              window.mountGroup = g => root.render(<DingTalkDutyEditor key={g.id + ":" + g.revision} group={g} profileLabel="Alibaba" stale={false} busy={false}
                onSave={patch => window.saved.push(patch)} onClose={() => {}} />)
              window.mountGroup(group)
            `,
          }))
        },
      }],
    })
    if (!built.success) throw new Error(built.logs.map(String).join("\n"))
    const browser = await chromium.launch({ executablePath })
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(3000)
      await page.setContent('<div id="root"></div>')
      await page.addScriptTag({ content: await built.outputs[0]!.text() })

      const aliasInput = page.getByLabel("触发词", { exact: true })
      const hostBox = page.getByLabel("允许访问此 Agent 的本地工作环境", { exact: true })
      const saveButton = page.getByRole("button", { name: "保存群设置", exact: true })

      await aliasInput.waitFor({ state: "visible" })
      await hostBox.waitFor({ state: "visible" })

      // 1. Typing keywords with accidental leading @ strips @ and saves aliasOverride + hostExecutionAuthorized.
      await aliasInput.fill("@SLA、SLA大屎")
      await hostBox.check()
      await saveButton.click()
      expect(await page.evaluate("window.saved")).toEqual([{
        hostExecutionAuthorized: true,
        aliasOverride: ["SLA", "SLA大屎"],
      }])

      // 2. Clearing keywords back to empty on an originally inherited-empty group still saves unrelated changes cleanly.
      await aliasInput.fill("")
      await saveButton.click()
      expect(await page.evaluate("window.saved")).toEqual([
        { hostExecutionAuthorized: true, aliasOverride: ["SLA", "SLA大屎"] },
        { hostExecutionAuthorized: true },
      ])

      // 3. Switching a freshly bound group to observe-only still explicitly opts out via aliasOverride: [].
      await page.evaluate(`window.saved = []; window.mountGroup({
        id: "g3", name: "新项目群", enabled: false, revision: 1, instructions: "",
        aliasOverride: null, triggerAliases: [], defaultReceiver: false,
        replyMode: "approval", monitorEnabled: false, monitorAction: "owner",
        selfTriggerEnabled: false, hostExecutionAuthorized: false,
      })`)
      await page.getByRole("form", { name: "新项目群 群设置" }).waitFor()
      await page.locator("select").first().selectOption("observe")
      await saveButton.click()
      expect(await page.evaluate("window.saved")).toEqual([{ aliasOverride: [] }])
    } finally {
      await browser.close()
    }
  }, 15000)
})
