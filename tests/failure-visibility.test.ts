import { describe, expect, test } from "bun:test"
import { toRunView } from "../src/main/project.ts"
import { chatReducer, emptyChat } from "../src/renderer/state/chat.ts"
import { describeFailure } from "../src/renderer/state/failure.ts"
import type { RunView } from "../vendor/voxloom-agent-client/src/index.ts"

test("permission denial tells the caller to use authorized operations", () => {
  const message = describeFailure({ code: "failed", reasonCode: "permission_denied" }, null)
  expect(message.title).toContain("权限不足")
  expect(message.fix).toContain("已授权")
})

function stubRun(overrides: Partial<RunView> = {}): RunView {
  return {
    taskId: "t1",
    status: "failed",
    revision: 2,
    title: "Test",
    input: "hello",
    agent: { ref: "a1", ownerAccountId: "u1", agentId: "a1", revision: 1 },
    createdAt: 1000,
    revokedAt: null,
    question: null,
    result: null,
    attention: null,
    attentionSource: null,
    team: null,
    collaboration: null,
    approvals: [],
    selfApprovals: [],
    mcpApprovals: [],
    cancellationRequested: false,
    conversation: "c1",
    ...overrides,
  }
}

describe("failure visibility across history reloads and model/executor errors", () => {
  test("toRunView projects bounded failure reason and detail and chatReducer restores them from history", () => {
    const projected = toRunView(stubRun({
      failure: { reasonCode: "runtime_failed", modelFailureLine: "模型服务返回 HTTP 401（未重试）" },
    }))
    expect(projected.failure).toEqual({
      reasonCode: "runtime_failed",
      modelFailureLine: "模型服务返回 HTTP 401（未重试）",
    })

    const state = chatReducer(emptyChat, {
      type: "history",
      turns: [{ input: "hello", run: projected }],
    })
    expect(state.turns[0]?.failure).toEqual({
      code: "failed",
      reasonCode: "runtime_failed",
      modelFailureLine: "模型服务返回 HTTP 401（未重试）",
    })
  })

  test("workspace contention gives the same actionable message on live events and history", () => {
    const expected = { title: "工作区正被另一个运行占用。", fix: "请等占用工作区的运行结束后重试。" }
    expect(describeFailure({ code: "failed", reasonCode: "workspace_busy" }, null)).toEqual(expected)
    const run = toRunView(stubRun({ failure: { reasonCode: "executor_run_failed", modelFailureLine: "工作区正被另一个运行占用（workspace_busy）" } }))
    const state = chatReducer(emptyChat, { type: "history", turns: [{ input: "hello", run }] })
    expect(describeFailure(state.turns[0]!.failure!, null)).toEqual(expected)
  })

  test("describeFailure gives actionable explanations for HTTP, network, timeout, and executor failures", () => {
    const auth = describeFailure({ code: "failed", reasonCode: "runtime_failed", modelFailureLine: "模型服务返回 HTTP 401（未重试）" }, null)
    expect(auth.title).toContain("API Key")
    expect(auth.title).toContain("HTTP 401")
    expect(auth.fix).toContain("设置 → 模型")

    const forbidden = describeFailure({ code: "failed", reasonCode: "runtime_failed", modelFailureLine: "模型服务返回 HTTP 403（未重试）" }, null)
    expect(forbidden.title).toContain("无权访问")
    expect(forbidden.fix).toContain("设置 → 模型")

    const notFound = describeFailure({ code: "failed", reasonCode: "runtime_failed", modelFailureLine: "模型服务返回 HTTP 404（未重试）" }, null)
    expect(notFound.title).toContain("Base URL")
    expect(notFound.fix).toContain("设置 → 模型")

    const rateLimited = describeFailure({ code: "failed", reasonCode: "runtime_failed", modelFailureLine: "模型服务返回 HTTP 429（rate_limit_error；已重试 1 次）" }, null)
    expect(rateLimited.title).toContain("限流")
    expect(rateLimited.fix).toBeTruthy()

    const upstream = describeFailure({ code: "failed", reasonCode: "runtime_failed", modelFailureLine: "模型服务返回 HTTP 503（overloaded_error；未重试）" }, null)
    expect(upstream.title).toContain("上游模型服务")
    expect(upstream.fix).toBeTruthy()

    const timeout = describeFailure({ code: "failed", reasonCode: "runtime_failed", modelFailureLine: "模型连接中断：本地代理空闲超时（已重试 2 次）" }, null)
    expect(timeout.title).toContain("超时")
    expect(timeout.fix).toContain("设置 → 分享与网络")

    const net = describeFailure({ code: "failed", reasonCode: "runtime_failed", modelFailureLine: "模型流中断：本地代理 ECONNREFUSED @0.2s，0 token（未重试）" }, null)
    expect(net.title).toContain("无法连接到模型服务")
    expect(net.fix).toContain("设置 → 分享与网络")

    const execStorage = describeFailure({
      code: "failed",
      reasonCode: "executor_run_failed",
      modelFailureLine: "执行服务内的 Runtime 未能启动（SQLITE_IOERR_SHMOPEN）",
    }, null)
    expect(execStorage.title).toContain("SQLITE_IOERR_SHMOPEN")
    expect(execStorage.fix).toContain("共享盘")

    const execBare = describeFailure({ code: "failed", reasonCode: "executor_run_failed" }, null)
    expect(execBare.title).toContain("executor_run_failed")
    expect(execBare.fix).toContain("设置 → 模型")

    const execDisc = describeFailure({ code: "failed", reasonCode: "executor_disconnected" }, null)
    expect(execDisc.title).toContain("executor_disconnected")
    expect(execDisc.fix).toBeTruthy()
  })
})
