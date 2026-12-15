import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { PersonalMemoryItemView, PersonalMemoryListView } from "../src/shared/personal-memory.ts"
import type { PersonalMemoryApi } from "../src/renderer/hooks/use-personal-memory.ts"
import { PersonalMemoryDrawer } from "../src/renderer/components/PersonalMemoryDrawer.tsx"
import { ConversationHeader } from "../src/renderer/components/ConversationHeader.tsx"

const item = (over: Partial<PersonalMemoryItemView> = {}): PersonalMemoryItemView => ({
  candidateId: "c1",
  shortCode: "ABC123",
  content: "用户希望我自称 flyclaw。",
  kind: "preference",
  tier: "observation",
  use: "retrieval",
  status: "active",
  revision: 1,
  createdAt: 1_700_000_000_000,
  expiresAt: null,
  ...over,
})

const makeApi = (over: Partial<PersonalMemoryApi> = {}): PersonalMemoryApi => ({
  data: null,
  loading: false,
  error: null,
  adding: false,
  addError: null,
  busyId: null,
  refresh: async () => undefined,
  remember: async () => true,
  edit: async () => true,
  confirm: async () => true,
  forget: async () => true,
  forgetMany: async () => ({ forgotten: 0, failed: 0 }),
  dreamNow: async () => ({ state: "started", day: "2026-12-15", used: 1, limit: 2 }),
  clearError: () => undefined,
  ...over,
})

const readyData = (over: Partial<PersonalMemoryListView> = {}): PersonalMemoryListView => ({
  supported: true,
  agent: [
    item({ candidateId: "a-conf", shortCode: "C001", tier: "confirmed", use: "profile", content: "每次回复末尾附一行下一步建议。" }),
    item({ candidateId: "a-obs", shortCode: "O002", tier: "observation", use: "retrieval", content: "用户希望我自称 flyclaw。" }),
  ],
  person: [
    item({ candidateId: "p-1", shortCode: "P001", tier: "confirmed", use: "profile", content: "用户偏好回答简洁、有信息量且有层次。" }),
  ],
  outcomes: [
    item({ candidateId: "out-1", shortCode: "E001", kind: "outcome", tier: "observation", use: "retrieval", content: "demo.tool|timeout|timed out" }),
  ],
  ...over,
})

describe("PersonalMemoryDrawer UI", () => {
  test("renders loading and unsupported states honestly", () => {
    const loadingHtml = renderToStaticMarkup(createElement(PersonalMemoryDrawer, {
      api: makeApi({ loading: true, data: null }),
      agentName: "flyclaw",
      onClose: () => undefined,
    }))
    expect(loadingHtml).toContain("正在读取记忆…")
    expect(loadingHtml).toContain("为 flyclaw 添加一条长期记忆")

    const unsupportedHtml = renderToStaticMarkup(createElement(PersonalMemoryDrawer, {
      api: makeApi({ data: { supported: false, agent: [], person: [], outcomes: [] } }),
      agentName: "flyclaw",
      onClose: () => undefined,
    }))
    expect(unsupportedHtml).toContain("当前引擎暂不支持查看个人记忆。")
  })

  test("renders agent, cross-agent person, and collapsed outcomes with correct actions", () => {
    const html = renderToStaticMarkup(createElement(PersonalMemoryDrawer, {
      api: makeApi({ data: readyData() }),
      agentName: "flyclaw",
      onClose: () => undefined,
    }))
    expect(html).toContain("本 Agent 的记忆")
    expect(html).toContain("2 条")
    expect(html).toContain("关于我（跨 Agent）")
    expect(html).toContain("1 条 · 对所有 Agent 生效")
    expect(html).toContain("已确认")
    expect(html).toContain("未确认观察")
    expect(html).toContain("常驻")
    expect(html).toContain("#C001")
    expect(html).toContain("#O002")
    expect(html).toContain("#P001")
    expect(html).toContain("近期工具异常记录（1）")
    expect(html).toContain("demo.tool|timeout|timed out")

    // Only the 1 unconfirmed non-outcome observation offers the Confirm button.
    expect(html.match(/>确认<\/button>/gu)).toHaveLength(1)
    // Outcomes cannot be edited; only the 3 non-outcome entries offer Edit.
    expect(html.match(/>编辑<\/button>/gu)).toHaveLength(3)
    // All 4 entries offer Forget.
    expect(html.match(/>遗忘<\/button>/gu)).toHaveLength(4)
  })

  test("renders empty states, errors, and escapes HTML in memory content", () => {
    const emptyHtml = renderToStaticMarkup(createElement(PersonalMemoryDrawer, {
      api: makeApi({
        data: { supported: true, agent: [], person: [], outcomes: [] },
        error: "读取失败：引擎未响应",
        addError: "不能保存敏感凭据",
      }),
      agentName: "flyclaw",
      onClose: () => undefined,
    }))
    expect(emptyHtml).toContain("暂无专属记忆。")
    expect(emptyHtml).toContain("暂无跨 Agent 个人资料。")
    expect(emptyHtml).toContain("读取失败：引擎未响应")
    expect(emptyHtml).toContain("不能保存敏感凭据")
    expect(emptyHtml).not.toContain("近期工具异常记录")

    const xssHtml = renderToStaticMarkup(createElement(PersonalMemoryDrawer, {
      api: makeApi({
        data: readyData({ agent: [item({ content: "<script>alert(1)</script>" })], person: [], outcomes: [] }),
      }),
      agentName: "flyclaw",
      onClose: () => undefined,
    }))
    expect(xssHtml).not.toContain("<script>")
    expect(xssHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
  })

  test("renders pending imported memories, search/batch controls, and manual dream trigger", () => {
    const html = renderToStaticMarkup(createElement(PersonalMemoryDrawer, {
      api: makeApi({
        data: readyData({
          agent: [
            item({ candidateId: "c-a2a", shortCode: "A9", origin: "a2a_dream", tier: "observation", use: "retrieval", content: "B300 NVFP4 块级缩放因子为 E4M3。" }),
          ],
          pending: [item({ candidateId: "pend-1", shortCode: "IMP1", status: "pending", tier: "observation", content: "导入的架构约定。" })],
        }),
        dreamNotice: "已启动记忆整理（今日第 1/2 次）",
      }),
      agentName: "flyclaw",
      onClose: () => undefined,
    }))
    expect(html).toContain("待确认记忆")
    expect(html).toContain("A2A 沉淀")
    expect(html).toContain("B300 NVFP4 块级缩放因子为 E4M3。")
    expect(html).toContain("导入的架构约定。")
    expect(html).toContain("常驻确认")
    expect(html).toContain("按需启用")
    expect(html).toContain("立即整理")
    expect(html).toContain("已启动记忆整理（今日第 1/2 次）")
    expect(html).toContain("批量管理")
    expect(html).toContain("搜索记忆内容")
  })

  test("ConversationHeader shows the memory toggle button with combined agent+person+pending count and new topic controls", () => {
    const withMem = renderToStaticMarkup(createElement(ConversationHeader, {
      agentName: "flyclaw",
      agentRef: "acc/a1",
      memory: makeApi({ data: readyData() }),
      newTopic: { inTopic: true, disabled: false, onStart: () => undefined, onReturnMain: () => undefined },
    }))
    expect(withMem).toContain("记忆 3")
    expect(withMem).toContain("新话题")
    expect(withMem).toContain("返回主对话")

    const withPending = renderToStaticMarkup(createElement(ConversationHeader, {
      agentName: "flyclaw",
      agentRef: "acc/a1",
      memory: makeApi({
        data: readyData({ pending: [item({ candidateId: "pend-1", status: "pending" })] }),
      }),
    }))
    expect(withPending).toContain("记忆 4 · 1待确认")

    const withoutMem = renderToStaticMarkup(createElement(ConversationHeader, {
      agentName: "flyclaw",
      agentRef: "acc/a1",
    }))
    expect(withoutMem).not.toContain("记忆")
  })
})
