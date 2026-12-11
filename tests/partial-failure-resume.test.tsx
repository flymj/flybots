import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { Chat, type TurnActions } from "../src/renderer/components/Chat.tsx"
import { builtinAgentIcon } from "../src/shared/agent-icons.ts"
import { chatReducer, emptyChat, type ChatState } from "../src/renderer/state/chat.ts"
import { continuePromptForTurn, describeFailure, savedDraftPathOfTurn } from "../src/renderer/state/failure.ts"
import type { RunViewModel } from "../src/shared/model.ts"

const actions: TurnActions = {
  reply: async () => false,
  loadApprovals: () => undefined,
  decide: async () => ({ consoleOnly: false }),
  reload: () => undefined,
  openInFlybots: () => undefined,
}

const makeRun = (overrides: Partial<RunViewModel> = {}): RunViewModel => ({
  runId: "run-1",
  status: "failed",
  revision: 2,
  title: "复核简报",
  input: "请复核",
  question: null,
  resultText: null,
  approvals: [],
  cancellationRequested: false,
  conversation: "conv-1",
  createdAt: 1_000,
  completedAt: 2_000,
  changes: [],
  ...overrides,
})

describe("partial failure summary & resume UX", () => {
  test("describeFailure gives actionable resumable descriptions for partial stop reasons", () => {
    for (const reason of [
      "termination_goal_unconfirmed",
      "forced_final_synthesis_missing_evidence",
      "run_work_budget_exhausted",
      "no_effective_progress",
      "completion_repair_budget_exhausted",
      "repeated_completion_rejection",
      "runtime_partial",
    ]) {
      const d = describeFailure({ code: "failed", reasonCode: reason }, null)
      expect(d.title).not.toContain(reason)
      expect(d.title).not.toContain("did not finish")
      expect(d.fix).toBeDefined()
      expect(d.resumable).toBe(true)
    }
  })

  test("live failed turn with preserved partial resultText settles into turn.answer and renders continue button", () => {
    const savedSummary = [
      "本轮在终审校验时仍有部分结论未完成核实，已按上限提前收尾，并保留当前草稿。",
      "> 完整草稿已保存至工作区：`.voxloom/saved-outputs/partial-coding-run-ae0114eb.md`（共 2375 字）",
      "**已生成草稿**\n\nSandWeaver 为 8×GH200 + 30×8 vCPU。",
    ].join("\n\n")

    let state: ChatState = chatReducer(emptyChat, { type: "sending", key: "k1", input: "请复核" })
    state = chatReducer(state, { type: "started", key: "k1", run: makeRun({ status: "running" }) })
    state = chatReducer(state, {
      type: "event",
      runId: "run-1",
      event: { readSeq: 1, at: 1_500, event: { kind: "terminal", code: "failed", reasonCode: "termination_goal_unconfirmed" } },
    })
    state = chatReducer(state, { type: "end", runId: "run-1", run: makeRun({ status: "failed", resultText: savedSummary }), error: null })

    const turn = state.turns[0]!
    expect(turn.status).toBe("failed")
    expect(turn.answer.commits.some((b) => b.text.includes("SandWeaver 为 8×GH200"))).toBe(true)
    expect(savedDraftPathOfTurn(turn)).toBe(".voxloom/saved-outputs/partial-coding-run-ae0114eb.md")
    expect(continuePromptForTurn(turn)).toContain(".voxloom/saved-outputs/partial-coding-run-ae0114eb.md")

    const html = renderToStaticMarkup(
      <Chat
        chat={state}
        agentName="M5观察员"
        agentIcon={builtinAgentIcon(undefined, "o/m5")}
        status={null}
        busyKeys={new Set()}
        actions={actions}
        onContinue={() => undefined}
      />,
    )
    expect(html).toContain("SandWeaver 为 8×GH200")
    expect(html).toContain("部分结论未完成核实")
    expect(html).toContain("继续补完")
    expect(html).not.toContain("The run did not finish")
  })

  test("reloaded history turn with saved partial summary still renders friendly resumable card", () => {
    const savedSummary = "完整草稿已保存至工作区：`.voxloom/saved-outputs/partial-run-reload.md`（共 3200 字）"
    const state = chatReducer(emptyChat, {
      type: "history",
      turns: [{ input: "复核", run: makeRun({ status: "failed", resultText: savedSummary }) }],
    })
    const html = renderToStaticMarkup(
      <Chat
        chat={state}
        agentName="M5观察员"
        agentIcon={builtinAgentIcon(undefined, "o/m5")}
        status={null}
        busyKeys={new Set()}
        actions={actions}
        onContinue={() => undefined}
      />,
    )
    expect(html).toContain("partial-run-reload.md")
    expect(html).toContain("部分结论未完成核实")
    expect(html).toContain("继续补完")
  })
})
