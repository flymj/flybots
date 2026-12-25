import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { NoticeBatch } from "../src/main/notice-batch.ts"
import { ReceivedTask, workSummary } from "../src/renderer/components/ReceivedTask.tsx"
import { applyActivityPage, noActivity, stepRows } from "../src/renderer/state/activity.ts"
import type { AgentExchangeView } from "../src/shared/model.ts"

const task: AgentExchangeView = {
  id: "call-1", direction: "incoming", conversationId: null, peerRef: "o/helper", peerName: "小助手", firstAt: 1_000, lastAt: 41_000, count: 2, state: "completed",
  request: "看看最近的提交有没有问题", result: "**没有问题**，三个提交都通过了测试。", question: null, childRunId: "run-1",
}
const draw = (patch: Partial<AgentExchangeView> = {}) => renderToStaticMarkup(<ReceivedTask task={{ ...task, ...patch }} botId="local" />)

describe("the task another Agent gave this one", () => {
  test("says who asked for what, how it stands and what was answered", () => {
    const html = draw()
    for (const text of ["小助手", "看看最近的提交有没有问题", "已完成", "<strong>没有问题</strong>", "用时 40s"]) expect(html).toContain(text)
  })
  test("while it works, there is no answer and no time yet", () => {
    const html = draw({ state: "working", result: null })
    expect(html).toContain("正在做")
    expect(html).not.toContain("我的答复")
    expect(html).not.toContain("用时")
  })
  test("a question back is shown until the task is over", () => {
    expect(draw({ state: "input_required", result: null, question: "哪个仓库？" })).toContain("哪个仓库？")
    expect(draw({ question: "哪个仓库？" })).not.toContain("哪个仓库？")
  })
  test("a task that ended without an answer says so", () => {
    expect(draw({ state: "failed", result: null })).toContain("没有给出答复")
  })
  test("the request is text, never markup", () => {
    expect(draw({ request: "<img src=x onerror=alert(1)>" })).not.toContain("<img src=x")
  })
  test("the summary counts what the run really did", () => {
    const item = (seq: number, phase: string, callId: string) => ({ seq, at: seq * 1_000, kind: "tool", phase, name: "bash", callId, input: "{\"command\":\"git log\"}" })
    const activity = applyActivityPage(noActivity, "run-1", { items: [item(1, "called", "a"), item(2, "completed", "a"), item(3, "called", "b"), item(4, "failed", "b")] as never, agentCalls: [], nextAfter: 4, hasMore: false })
    expect(workSummary(stepRows(activity, "run-1", { live: false }), 40_000)).toBe("2 步 · 1 步出错 · 用时 40s")
  })
})

test("finished tasks: the first is told at once, the rest of the minute together", async () => {
  const shown: number[][] = []
  const batch = new NoticeBatch<number>((items) => shown.push([...items]), 30)
  batch.add(1); batch.add(2); batch.add(3)
  expect(shown).toEqual([[1]])
  await Bun.sleep(50)
  expect(shown).toEqual([[1], [2, 3]])
  batch.add(4); batch.clear()
  await Bun.sleep(50)
  expect(shown).toHaveLength(2)
  await Bun.sleep(20)
  batch.add(5)
  expect(shown.at(-1)).toEqual([5])
  batch.dispose()
})
