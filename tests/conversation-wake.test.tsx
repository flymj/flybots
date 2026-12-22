// A turn the engine started to wake the Agent with finished background work: how it is projected, kept in the chat state and drawn.
import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { Chat, wakeLine, type TurnActions } from "../src/renderer/components/Chat.tsx"
import { appReducer, initialState, unreadAgentsOf } from "../src/renderer/state/app-state.ts"
import { activeTurn, chatReducer, composerGate, emptyChat, runsToFollow, visibleTurns, type ChatState } from "../src/renderer/state/chat.ts"
import { toTurnView } from "../src/main/project.ts"
import { builtinAgentIcon } from "../src/shared/agent-icons.ts"
import type { AgentView, BotView, RunViewModel } from "../src/shared/model.ts"
import type { ConversationTurn } from "../vendor/voxloom-agent-client/src/index.ts"

const NOTICE = "【系统通知】这不是用户的新消息 SECRET-NOTICE"
const sdkRun = (extra: Record<string, unknown> = {}) => ({
  taskId: "run-w1", status: "completed", revision: 3, title: "t", input: NOTICE, agent: { ref: "o/a", ownerAccountId: "o", agentId: "a", revision: 1 }, createdAt: 100, revokedAt: null, question: null,
  result: { text: "构建完成，一切正常。", completedAt: 200 }, attention: null, attentionSource: null, team: null, collaboration: null, approvals: [], selfApprovals: [], mcpApprovals: [],
  cancellationRequested: false, conversation: "conv-1", ...extra,
})
const wakeTurn = (extra: Record<string, unknown> = {}, run: Record<string, unknown> = {}): ConversationTurn =>
  ({ input: "", origin: "wake", wake: { kind: "background", title: "build the project" }, run: sdkRun(run), ...extra }) as unknown as ConversationTurn

describe("projection of a wake turn", () => {
  test("no user input, the notice never reaches the page, and only the kind and a bounded title cross", () => {
    const view = toTurnView(wakeTurn({ input: NOTICE }))
    expect(view).toMatchObject({ input: "", origin: "wake", wake: { kind: "background", title: "build the project" } })
    expect(view.run.input).toBe("")
    expect(JSON.stringify(view)).not.toContain("SECRET-NOTICE")
    expect(view.run.resultText).toBe("构建完成，一切正常。")
    const long = toTurnView(wakeTurn({ wake: { kind: "watch", title: "x".repeat(500), extra: "no" } }))
    expect(long.wake).toEqual({ kind: "watch", title: "x".repeat(160) })
  })

  test("a run view that says it is a wake is one even when the entry does not (and a kind it does not know is a background task)", () => {
    const view = toTurnView(wakeTurn({ origin: undefined, wake: undefined }, { origin: "wake", wake: { kind: "future", title: "T" } }))
    expect(view).toMatchObject({ input: "", origin: "wake", wake: { kind: "background", title: "T" } })
  })

  test("routine and user turns are unchanged", () => {
    expect(toTurnView({ input: "hello", run: sdkRun({ input: "hello" }) } as unknown as ConversationTurn)).toMatchObject({ input: "hello" })
    expect(toTurnView({ input: "", origin: "routine", run: sdkRun() } as unknown as ConversationTurn)).toMatchObject({ input: "", origin: "routine" })
    expect(toTurnView({ input: "hello", run: sdkRun({ input: "hello" }) } as unknown as ConversationTurn).wake).toBeUndefined()
  })
})

const loaded = (turns: ReturnType<typeof toTurnView>[]): ChatState => chatReducer(emptyChat, { type: "history", turns })

describe("a wake turn in the chat state", () => {
  test("history keeps it as a turn without user text; a running one is followed (attached) and counts as the turn in progress", () => {
    const user = toTurnView({ input: "build it", run: sdkRun({ taskId: "run-u", input: "build it", createdAt: 50 }) } as unknown as ConversationTurn)
    const running = toTurnView(wakeTurn({}, { status: "running", result: null, createdAt: 300 }))
    const state = loaded([user, running])
    expect(state.turns.map((turn) => [turn.runId, turn.origin, turn.input])).toEqual([["run-u", undefined, "build it"], ["run-w1", "wake", ""]])
    expect(state.turns[1]!.wake).toEqual({ kind: "background", title: "build the project" })
    expect(runsToFollow(state)).toEqual(["run-w1"])
    expect(activeTurn(state)?.runId).toBe("run-w1")
    expect(composerGate(state).enabled).toBe(false)
  })

  test("once it ends the reply is a normal answer, the origin survives later history reads, and the composer is free again", () => {
    const running = toTurnView(wakeTurn({}, { status: "running", result: null }))
    let state = loaded([running])
    state = chatReducer(state, { type: "event", runId: "run-w1", event: { readSeq: 1, at: 1, event: { kind: "output.delta", outputId: "o1", text: "构建" } } as never })
    state = chatReducer(state, { type: "end", runId: "run-w1", run: toTurnView(wakeTurn()).run, error: null })
    expect(state.turns[0]).toMatchObject({ origin: "wake", input: "", status: "completed" })
    expect(state.turns[0]!.run?.resultText).toBe("构建完成，一切正常。")
    expect(composerGate(state).enabled).toBe(true)
    const again = chatReducer(state, { type: "history", turns: [toTurnView(wakeTurn())] })
    expect(again.turns[0]).toMatchObject({ origin: "wake", input: "", wake: { kind: "background", title: "build the project" } })
    expect(visibleTurns(again)).toHaveLength(1)
  })
})

const actions: TurnActions = { reply: async () => false, loadApprovals: () => undefined, decide: async () => ({ consoleOnly: false }), reload: () => undefined, openInFlybots: () => undefined }
const draw = (chat: ChatState): string => renderToStaticMarkup(<Chat chat={chat} agentName="Helper" agentIcon={builtinAgentIcon(undefined, "o/a")} status={null} busyKeys={new Set()} actions={actions} steps={{ onWant: () => undefined }} />)

describe("drawing a wake turn", () => {
  test("a muted line instead of a user bubble, then the Agent's reply as a normal Agent message", () => {
    const html = draw(loaded([toTurnView(wakeTurn())]))
    expect(html).toContain("Background task finished: build the project")
    expect(html).not.toContain('class="bubble user"')
    expect(html).toContain("构建完成，一切正常。")
    expect(html).toContain('data-origin="wake"')
    expect(html.indexOf("Background task finished")).toBeLessThan(html.indexOf("构建完成"))
    expect(html).not.toContain("SECRET-NOTICE")
  })

  test("a watch says Watch:, and an ordinary turn still has its user bubble and no wake line", () => {
    expect(draw(loaded([toTurnView(wakeTurn({ wake: { kind: "watch", title: "CI #7" } }))]))).toContain("Watch: CI #7")
    expect(wakeLine({ kind: "watch", title: "" })).toBe("Watch triggered")
    expect(wakeLine(undefined)).toBe("Background task finished")
    const user = draw(loaded([toTurnView({ input: "hello there", run: sdkRun({ input: "hello there" }) } as unknown as ConversationTurn)]))
    expect(user).toContain("hello there")
    expect(user).not.toContain("Background task finished")
  })

  test("a routine entry keeps drawing as before: no bubble, no wake line", () => {
    const html = draw(loaded([toTurnView({ input: "", origin: "routine", run: sdkRun({ input: "raw routine prompt" }) } as unknown as ConversationTurn)]))
    expect(html).not.toContain("raw routine prompt")
    expect(html).not.toContain("Background task finished")
    expect(html).toContain('data-origin="routine"')
  })
})

test("consecutive empty routine failures fold together without hiding results or interactive failures", () => {
  const failed = (id: string, createdAt: number, origin?: "routine") => toTurnView({
    input: origin === "routine" ? "" : "manual request", origin,
    run: sdkRun({ taskId: id, status: "failed", createdAt, result: null }),
  } as unknown as ConversationTurn)
  const notify = toTurnView({ input: "", origin: "routine", run: sdkRun({ taskId: "notify", createdAt: 300 }) } as unknown as ConversationTurn)
  const html = draw(loaded([failed("r1", 100, "routine"), failed("r2", 200, "routine"), notify, failed("manual", 400)]))
  const [_, folded, rest] = html.match(/<summary>2 routine runs failed<\/summary>(.*?)<\/article><\/details>(.*)/s) ?? []
  expect(folded).toBeDefined()
  expect(folded?.match(/<span class="steps-summary">Run details<\/span>/g)).toHaveLength(2)
  expect(folded).toContain("The run did not finish: failed.")
  expect(folded).not.toContain("manual request")
  expect(rest).toContain("构建完成，一切正常。")
  expect(rest).toContain("manual request")
  expect(rest).toMatch(/role="alert".*The run did not finish: failed\./)

  const actionable = loaded([failed("actionable", 100, "routine")])
  const actionableHtml = draw({ ...actionable, turns: actionable.turns.map(turn => ({ ...turn, failure: { code: "failed", reasonCode: "executor_unavailable" } })) })
  expect(actionableHtml).not.toContain("routine run failed</summary>")
  expect(actionableHtml).toMatch(/role="alert".*executor is not connected/)
})

describe("a wake in a conversation that is not open", () => {
  const agent = { ref: "o/a", ownerAccountId: "o", agentId: "a", name: "Helper" } as unknown as AgentView
  const bot = { id: "srv", kind: "voxloom", name: "srv" } as unknown as BotView
  const base = appReducer(appReducer(initialState, { type: "bots", bots: [bot] }), { type: "agents_read", botId: "srv", result: { ok: true, value: [agent] } })

  test("marks the Agent unread once, through the existing unread set", () => {
    let state = appReducer(base, { type: "wake_unread", botId: "srv", agent: { ownerAccountId: "o", agentId: "a" } })
    expect(state.unreadByBot["srv"]).toEqual(["o/a"])
    expect(appReducer(state, { type: "wake_unread", botId: "srv", agent: { ownerAccountId: "o", agentId: "a" } })).toBe(state)
    state = appReducer(base, { type: "wake_unread", botId: "srv", agent: { ownerAccountId: "o", agentId: "unknown" } })
    expect(state.unreadByBot["srv"] ?? []).toEqual([])
    expect(unreadAgentsOf(base).size).toBe(0)
  })
})
