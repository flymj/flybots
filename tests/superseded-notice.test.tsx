// A run the page stopped waiting on (superseded): the notice says in Chinese where the message went and what is
// being done about the old run's outcome, and the status poller keeps asking the engine until it settles.
import { describe, expect, mock, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { Chat, type TurnActions } from "../src/renderer/components/Chat.tsx"
import { chatGate, chatReducer, emptyChat, runsAwaitingOutcome, type ChatAction, type ChatState } from "../src/renderer/state/chat.ts"
import { useRunFollower } from "../src/renderer/hooks/use-run-follower.ts"
import { builtinAgentIcon } from "../src/shared/agent-icons.ts"
import type { IpcError, Result, RunViewModel } from "../src/shared/model.ts"

const view = (partial: Partial<RunViewModel> = {}): RunViewModel => ({ runId: "r1", status: "running", revision: 1, title: "t", input: "hi", question: null, resultText: null, approvals: [], cancellationRequested: false, conversation: "c1", createdAt: 1, changes: [], ...partial })
const actions: TurnActions = { reply: async () => false, loadApprovals: () => undefined, decide: async () => ({ consoleOnly: false }), cancelRun: () => undefined, reload: () => undefined, openInFlybots: () => undefined }
const draw = (chat: ChatState): string => renderToStaticMarkup(<Chat chat={chat} agentName="Helper" agentIcon={builtinAgentIcon(undefined, "o/a")} status={null} busyKeys={new Set()} actions={actions} />)
const superseded = (): ChatState => chatReducer(
  chatReducer(chatReducer(emptyChat, { type: "sending", key: "k1", input: "hi" }), { type: "started", key: "k1", run: view() }),
  { type: "superseded", runId: "r1" },
)

describe("the superseded notice", () => {
  test("says in Chinese that the message went out as a new run and still lets the user stop the unfinished old reply", () => {
    const state = superseded()
    const html = draw(state)
    expect(html).toContain("这条回复还没结束就不再接受新消息，你的消息已作为新一轮发送")
    expect(html).toContain("最终结果")
    expect(html).toContain("停止这条回复")
    expect(html).not.toContain("This run stopped accepting messages")
    expect(chatGate(state).canCancel).toBe(true)

    const stopping = chatReducer(state, { type: "run", run: view({ cancellationRequested: true }) })
    expect(draw(stopping)).toContain("正在停止…")
    expect(chatGate(stopping).cancelling).toBe(true)
  })

  test("once the engine settles the run the notice is gone and the final answer shows", () => {
    const settled = chatReducer(superseded(), { type: "settled", runId: "r1", run: view({ status: "completed", revision: 2, resultText: "做完了。", completedAt: 9 }) })
    const html = draw(settled)
    expect(html).not.toContain("这条回复还没结束")
    expect(html).toContain("做完了。")
  })
})

describe("runsAwaitingOutcome", () => {
  test("lists only superseded runs the engine has not settled", () => {
    const state = superseded()
    expect(runsAwaitingOutcome(state)).toEqual(["r1"])
    expect(runsAwaitingOutcome(emptyChat)).toEqual([])
    const settled = chatReducer(state, { type: "settled", runId: "r1", run: view({ status: "completed", revision: 2, resultText: "done", completedAt: 9 }) })
    expect(runsAwaitingOutcome(settled)).toEqual([])
    const running = chatReducer(chatReducer(emptyChat, { type: "sending", key: "k1", input: "hi" }), { type: "started", key: "k1", run: view() })
    expect(runsAwaitingOutcome(running)).toEqual([])
  })
})

const flush = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve() }

describe("the follower settles a superseded run", () => {
  test("polls the engine for the stepped-aside run and dispatches settled when it is final", async () => {
    const timers: Array<() => void> = []
    const realInterval = globalThis.setInterval
    const realClear = globalThis.clearInterval
    ;(globalThis as { setInterval: unknown }).setInterval = (fn: () => void) => { timers.push(fn); return timers.length }
    ;(globalThis as { clearInterval: unknown }).clearInterval = () => undefined
    const hadWindow = "window" in globalThis
    const realWindow = (globalThis as { window?: unknown }).window
    const realAdd = globalThis.addEventListener
    const realRemove = globalThis.removeEventListener
    let reads = 0
    let final = false
    const dispatched: Array<{ conversationId: string; action: { type: string; runId?: string; run?: RunViewModel } }> = []
    const flybots = {
      onRun: () => () => undefined,
      attachRun: async (): Promise<Result<null>> => ({ ok: true, value: null }),
      getRun: async (): Promise<Result<RunViewModel>> => {
        reads += 1
        return { ok: true, value: final ? view({ status: "completed", revision: 2, resultText: "done", completedAt: 9 }) : view() }
      },
    }
    ;(globalThis as { window: unknown }).window = { flybots, addEventListener: () => undefined, removeEventListener: () => undefined }
    ;(globalThis as { addEventListener: unknown }).addEventListener = () => undefined
    ;(globalThis as { removeEventListener: unknown }).removeEventListener = () => undefined
    const state = superseded()
    let current: { chats: Record<string, ChatState> } = { chats: { c1: state } }
    const options = {
      get chats() { return current.chats },
      botIdFor: () => "b1",
      dispatchChat: (conversationId: string, action: ChatAction) => {
        dispatched.push({ conversationId, action })
        current = { chats: { ...current.chats, [conversationId]: chatReducer(current.chats[conversationId] ?? emptyChat, action) } }
      },
    }
    const effects: Array<() => void> = []
    const cleanups: Array<() => void> = []
    // A copy: mock.module changes the namespace in place, so restoring the namespace would keep the mock.
    const realReact = { ...await import("react") }
    mock.module("react", () => ({
      ...realReact,
      useEffect: (fn: () => (() => void) | void) => { effects.push(fn as () => void) },
      useRef: (initial: unknown) => ({ current: initial }),
    }))
    try {
      useRunFollower(options)
      for (const effect of effects) { const cleanup = effect(); if (typeof cleanup === "function") cleanups.push(cleanup) }
      expect(timers.length).toBe(1)
      final = true
      timers[0]!()
      await flush()
      expect(reads).toBe(1)
      expect(dispatched.length).toBe(1)
      expect(dispatched[0]).toMatchObject({ conversationId: "c1", action: { type: "settled", runId: "r1" } })
      expect(dispatched[0]!.action.run?.status).toBe("completed")
      timers[0]!()
      await flush()
      expect(reads).toBe(1)
    } finally {
      for (const cleanup of cleanups) cleanup()
      mock.module("react", () => realReact)
      ;(globalThis as { setInterval: unknown }).setInterval = realInterval
      ;(globalThis as { clearInterval: unknown }).clearInterval = realClear
      ;(globalThis as { addEventListener: unknown }).addEventListener = realAdd
      ;(globalThis as { removeEventListener: unknown }).removeEventListener = realRemove
      if (hadWindow) (globalThis as { window: unknown }).window = realWindow
      else delete (globalThis as { window?: unknown }).window
    }
  })
})