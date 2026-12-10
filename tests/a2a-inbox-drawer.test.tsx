import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { wakeLine } from "../src/renderer/components/Chat.tsx"
import { A2aInboxDrawer } from "../src/renderer/components/A2aInboxDrawer.tsx"
import type { A2aInboxApi } from "../src/renderer/hooks/use-a2a-inbox.ts"

describe("L0 Activity elsewhere — renderer drawer & wake label", () => {
  test("wakeLine formats inbound A2A wakes clearly", () => {
    expect(wakeLine({ kind: "a2a", title: "QwenWork" })).toBe("Inbound A2A: QwenWork")
    expect(wakeLine({ kind: "a2a", title: "" })).toBe("Inbound A2A exchange")
  })

  test("A2aInboxDrawer renders caller label, excerpts and actions cleanly", () => {
    const api: A2aInboxApi = {
      supported: true,
      unsupportedReason: null,
      items: [
        {
          taskId: "22d6e333-bd36-41a2-97c6-81bbdf7dba75",
          contextId: "ctx-1",
          tokenId: "tok-1",
          callerLabel: "QwenWork",
          state: "completed",
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_010_000,
          requestExcerpt: "12-10 14:20 补拉报告摘要",
          answerExcerpt: "通道恢复、五路取数成功",
          requestChars: 3471,
          answerChars: 812,
        },
      ],
      nextCursor: null,
      loading: false,
      loadingMore: false,
      error: null,
      fullByTaskId: {},
      loadingTaskId: null,
      detailErrorByTaskId: {},
      refresh: async () => undefined,
      loadMore: async () => undefined,
      loadFull: async () => null,
    }
    const html = renderToStaticMarkup(
      <A2aInboxDrawer api={api} agentName="SLA大屎" onClose={() => undefined} onQuickFill={() => undefined} />,
    )
    expect(html).toContain("外部动态 · SLA大屎")
    expect(html).toContain("QwenWork")
    expect(html).toContain("3471 字")
    expect(html).toContain("展开全文")
    expect(html).toContain("问本 Agent")
  })
})
