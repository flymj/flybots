import { describe, expect, test } from "bun:test"
import { applyCommit, applyDelta, applyReset, displayBlocks, emptyAnswer, finalText, hasAnswer, type AnswerState } from "../src/renderer/state/answer-stream.ts"
import { appReducer, conversationRows, initialState, unreadAgentsOf, viewingEarlier, type AppState } from "../src/renderer/state/app-state.ts"
import { agentThreadId, isAgentThread } from "../src/shared/agent-thread.ts"
import { activeTurn, chatGate, chatReducer, composerGate, emptyChat, runsToFollow, type ChatAction, type ChatState } from "../src/renderer/state/chat.ts"
import { shouldSend } from "../src/renderer/state/composer.ts"
import { describeFailure, modelFixCommand } from "../src/renderer/state/failure.ts"
import { renderMarkdown } from "../src/renderer/state/markdown.ts"
import { describeStatus } from "../src/renderer/state/status-text.ts"
import type { AgentView, AppStatus, ConversationView, LoggedRunEvent, RunViewModel } from "../src/shared/model.ts"

const text = (state: AnswerState): string[] => displayBlocks(state).map((block) => `${block.kind}${block.streaming ? "~" : ""}:${block.text}`)

describe("answer stream", () => {
  test("deltas append and show as streaming; the commit replaces them", () => {
    let s = applyDelta(emptyAnswer, "o1", "Hel")
    s = applyDelta(s, "o1", "lo")
    expect(text(s)).toEqual(["answer~:Hello"])
    s = applyCommit(s, "o1", "Hello there", false)
    expect(text(s)).toEqual(["answer:Hello there"])
  })

  test("reset retracts what streamed; the new stream starts clean", () => {
    let s = applyDelta(emptyAnswer, "o1", "wrong start")
    s = applyReset(s, "o1")
    expect(text(s)).toEqual([])
    s = applyDelta(s, "o1", "right")
    expect(text(s)).toEqual(["answer~:right"])
  })

  test("a commit that is not a continuation of what streamed replaces it (no leftover streamed text)", () => {
    let s = applyDelta(emptyAnswer, "o1", "draft text")
    s = applyCommit(s, "o1", "completely different", false)
    expect(text(s)).toEqual(["answer:completely different"])
  })

  test("a progress commit is a dim note, not part of the answer", () => {
    let s = applyDelta(emptyAnswer, "p1", "Looking into it")
    s = applyCommit(s, "p1", "Looking into it", true)
    expect(text(s)).toEqual(["progress:Looking into it"])
    expect(hasAnswer(s)).toBe(false)
    s = applyCommit(applyDelta(s, "o2", "Done."), "o2", "Done.", false)
    expect(text(s)).toEqual(["progress:Looking into it", "answer:Done."])
  })

  test("the final answer committed twice (model turn, then result) is shown once", () => {
    let s = applyCommit(emptyAnswer, "turn-1", "The answer.", false)
    s = applyCommit(s, "result", "The answer.", false)
    expect(text(s)).toEqual(["answer:The answer."])
    expect(finalText(s, "result")).toBe("The answer.")
    // ...also with a progress note in between, as `voxloom ask` treats it.
    let t = applyCommit(emptyAnswer, "turn-1", "A", false)
    t = applyCommit(t, "p", "note", true)
    t = applyCommit(t, "result", "A", false)
    expect(text(t)).toEqual(["answer:A", "progress:note"])
  })

  test("new output after a commit is a new block; different text is not deduplicated", () => {
    let s = applyCommit(emptyAnswer, "o1", "First.", false)
    s = applyCommit(applyDelta(s, "o2", "Sec"), "o2", "Second.", false)
    expect(text(s)).toEqual(["answer:First.", "answer:Second."])
  })

  test("finalText: the named output wins, else the last non-progress commit", () => {
    let s = applyCommit(emptyAnswer, "a", "one", false)
    s = applyCommit(s, "b", "two", false)
    s = applyCommit(s, "c", "note", true)
    expect(finalText(s)).toBe("two")
    expect(finalText(s, "a")).toBe("one")
    expect(finalText(emptyAnswer)).toBeUndefined()
  })

  test("a QCA reply echoed as progress appears once, with distinct progress still in order", () => {
    const reply = "Checked the project.\n\n- Build passed"
    for (const echoFirst of [true, false]) {
      let state = applyCommit(emptyAnswer, "p1", "Checked the project.", true)
      if (echoFirst) state = applyCommit(state, "status", reply + "\n", true)
      if (echoFirst) expect(text(state)).toContain("progress:" + reply + "\n")
      state = applyCommit(state, "artifact", reply, false)
      if (!echoFirst) state = applyCommit(state, "status", reply + "\n", true)
      state = applyCommit(state, "p2", "Saved the report.", true)
      expect(text(state)).toEqual(["progress:Checked the project.", "answer:" + reply, "progress:Saved the report."])
      expect(state.commits.map(block => block.outputId)).toContain("status")
    }
  })
})

const ev = (readSeq: number, event: Record<string, unknown> & { kind: string }): LoggedRunEvent => ({ readSeq, at: readSeq, event })
const view = (partial: Partial<RunViewModel> = {}): RunViewModel => ({ runId: "r1", status: "running", revision: 1, title: "t", input: "hi", question: null, resultText: null, approvals: [], cancellationRequested: false, conversation: "c1", createdAt: 1, changes: [], ...partial })
const run = (actions: ChatAction[], from: ChatState = emptyChat): ChatState => actions.reduce(chatReducer, from)
const started = (): ChatState => run([{ type: "sending", key: "k1", input: "hi" }, { type: "started", key: "k1", run: view() }])

describe("chat reducer", () => {
  test("send, stream, complete", () => {
    let s = run([{ type: "sending", key: "k1", input: "hi" }])
    expect(s.turns[0]).toMatchObject({ status: "starting", runId: null })
    expect(composerGate(s)).toMatchObject({ enabled: false, canCancel: false })
    s = chatReducer(s, { type: "started", key: "k1", run: view() })
    expect(s.turns[0]).toMatchObject({ runId: "r1", status: "running" })
    expect(runsToFollow(s)).toEqual(["r1"])
    s = run([
      { type: "event", runId: "r1", event: ev(1, { kind: "stage", code: "reply_started" }) },
      { type: "event", runId: "r1", event: ev(2, { kind: "body.delta", outputId: "o", delta: "Hi " }) },
      { type: "event", runId: "r1", event: ev(3, { kind: "body.commit", outputId: "o", text: "Hi there" }) },
      { type: "event", runId: "r1", event: ev(4, { kind: "body.commit", outputId: "result", text: "Hi there" }) },
      { type: "event", runId: "r1", event: ev(5, { kind: "terminal", code: "completed", resultOutputId: "result" }) },
    ], s)
    expect(s.turns[0]!.status).toBe("completed")
    expect(text(s.turns[0]!.answer)).toEqual(["answer:Hi there"])
    expect(composerGate(s).enabled).toBe(true)
    // The stream is still followed until its end message arrives, then it is not.
    expect(runsToFollow(s)).toEqual(["r1"])
    s = chatReducer(s, { type: "end", runId: "r1", run: view({ status: "completed", resultText: "Hi there" }), error: null })
    expect(runsToFollow(s)).toEqual([])
    expect(text(s.turns[0]!.answer)).toEqual(["answer:Hi there"]) // the final view did not add the answer again
  })

  test("question, reply, continue", () => {
    let s = run([{ type: "event", runId: "r1", event: ev(1, { kind: "question", text: "Which one?", interaction: { token: "t", choices: ["A", "B"] } }) }], started())
    expect(s.turns[0]).toMatchObject({ status: "waiting_input", question: { text: "Which one?", choices: ["A", "B"] } })
    expect(composerGate(s)).toMatchObject({ enabled: false, canCancel: true })
    expect(composerGate(s).reason).toContain("waiting for your answer")
    // The reply returns a fresh view; then the run works again and the question goes away.
    s = chatReducer(s, { type: "run", run: view({ status: "running", revision: 3 }) })
    expect(s.turns[0]).toMatchObject({ status: "running", question: null })
    s = chatReducer(s, { type: "event", runId: "r1", event: ev(2, { kind: "body.delta", outputId: "o", delta: "ok" }) })
    expect(s.turns[0]!.status).toBe("running")
  })

  test("a replayed question that was answered long ago does not reopen the card", () => {
    const s = run([
      { type: "event", runId: "r1", event: ev(1, { kind: "question", text: "Which?" }) },
      { type: "event", runId: "r1", event: ev(2, { kind: "status", code: "running" }) },
      { type: "event", runId: "r1", event: ev(3, { kind: "body.commit", outputId: "o", text: "Done" }) },
    ], started())
    expect(s.turns[0]).toMatchObject({ status: "running", question: null })
  })

  test("approval: waiting, then the fresh view lists it, then running", () => {
    let s = run([{ type: "event", runId: "r1", event: ev(1, { kind: "status", code: "waiting_approval" }) }], started())
    expect(s.turns[0]!.status).toBe("waiting_approval")
    expect(composerGate(s).reason).toContain("approval")
    s = chatReducer(s, { type: "run", run: view({ status: "waiting_for_approval", approvals: [{ approvalId: "a1", target: "Send mail", consoleOnly: false }] }) })
    expect(s.turns[0]!.status).toBe("waiting_approval")
    expect(s.turns[0]!.run?.approvals).toHaveLength(1)
    s = chatReducer(s, { type: "run", run: view({ status: "running", revision: 5 }) })
    expect(s.turns[0]!.status).toBe("running")
  })

  test("busy: one active turn blocks the composer, a terminal one does not", () => {
    const s = started()
    expect(activeTurn(s)?.key).toBe("k1")
    expect(composerGate(s)).toMatchObject({ enabled: false, canCancel: true })
    const done = chatReducer(s, { type: "event", runId: "r1", event: ev(1, { kind: "terminal", code: "completed" }) })
    expect(composerGate(done)).toEqual({ enabled: true, reason: null, canCancel: false })
  })

  test("steering: the chat gate stays open while a run is active; quick ask's gate still locks", () => {
    const s = started()
    expect(chatGate(s)).toMatchObject({ enabled: true, canCancel: true })
    expect(chatGate(s).reason).toBeNull()
    expect(composerGate(s).enabled).toBe(false)
    const done = chatReducer(s, { type: "event", runId: "r1", event: ev(1, { kind: "terminal", code: "completed" }) })
    expect(chatGate(done)).toEqual({ enabled: true, reason: null, canCancel: false })
  })

  test("steering: waiting for an answer keeps the input open and cancel available", () => {
    const s = run([{ type: "event", runId: "r1", event: ev(1, { kind: "question", text: "Which?" }) }], started())
    expect(chatGate(s)).toMatchObject({ enabled: true, canCancel: true })
    expect(chatGate(s).reason).toContain("answer")
  })

  test("a stale history response cannot resurrect a recovered run or drop its steer", () => {
    const current = run([
      { type: "steered", runId: "r1", id: "s1", input: "focus on fabric", at: 10 },
      { type: "reconciled", run: view({ status: "completed", resultText: "Recovered." }) },
      { type: "history", turns: [{ input: "read", run: view({ status: "running" }) }] },
    ], started())
    expect(current.turns[0]).toMatchObject({ status: "completed", steers: [{ input: "focus on fabric" }] })
    expect(text(current.turns[0]!.answer)).toEqual(["answer:Recovered."])
  })

  test("cancel: the request is reflected, the terminal event ends the turn as cancelled", () => {
    let s = chatReducer(started(), { type: "run", run: view({ cancellationRequested: true }) })
    expect(composerGate(s).canCancel).toBe(false) // already asked
    s = chatReducer(s, { type: "event", runId: "r1", event: ev(1, { kind: "terminal", code: "cancelled" }) })
    expect(s.turns[0]).toMatchObject({ status: "cancelled", failure: null })
  })

  test("a failed run carries its reason; a model-less failure becomes guidance", () => {
    const s = chatReducer(started(), { type: "event", runId: "r1", event: ev(1, { kind: "terminal", code: "failed", reasonCode: "personal_model_unavailable" }) })
    expect(s.turns[0]).toMatchObject({ status: "failed", failure: { code: "failed", reasonCode: "personal_model_unavailable" } })
    const words = describeFailure(s.turns[0]!.failure!, "/data/vox")
    expect(words.title).toContain("no usable model")
    expect(words.fix).toContain('voxloom --data-dir "/data/vox" provisions add-provider')
    expect(modelFixCommand(null)).toBe("voxloom provisions add-provider --provider ID --label TEXT --base-url URL --api-key KEY --models ID,ID")
  })

  test("errors: a refused send removes the optimistic turn and leaves a notice; a broken stream is shown on the turn", () => {
    let s = run([{ type: "sending", key: "k2", input: "again" }, { type: "send_failed", key: "k2", error: { code: "conversation_busy", message: "busy" } }])
    expect(s.turns).toHaveLength(0)
    expect(s.notice?.code).toBe("conversation_busy")
    s = chatReducer(s, { type: "dismiss_notice" })
    expect(s.notice).toBeNull()
    s = chatReducer(started(), { type: "end", runId: "r1", run: null, error: { code: "unavailable", message: "lost" } })
    expect(s.turns[0]).toMatchObject({ streamError: { code: "unavailable" }, streamEnded: true })
    expect(runsToFollow(s)).toEqual([])
  })

  test("history seeds finished turns with their answer and keeps unfinished ones followable", () => {
    const s = chatReducer(emptyChat, { type: "history", turns: [
      { input: "q1", run: view({ runId: "a", status: "completed", resultText: "A1" }) },
      { input: "q2", run: view({ runId: "b", status: "waiting_for_input", question: "Sure?" }) },
    ] })
    expect(s.turns.map((t) => [t.input, t.status])).toEqual([["q1", "completed"], ["q2", "waiting_input"]])
    expect(text(s.turns[0]!.answer)).toEqual(["answer:A1"])
    expect(s.turns[1]!.question).toEqual({ text: "Sure?", choices: [] })
    expect(runsToFollow(s)).toEqual(["b"])
  })

  test("reading the history again (the Agent's conversation is shared with quick ask) keeps a turn's own failure reason", () => {
    let s = chatReducer(emptyChat, { type: "sending", key: "k", input: "hello" })
    s = chatReducer(s, { type: "started", key: "k", run: view({ runId: "r1", status: "running" }) })
    s = chatReducer(s, { type: "event", runId: "r1", event: { readSeq: 1, at: 1, event: { kind: "terminal", code: "failed", reasonCode: "model_unavailable", modelFailureLine: "no usable model" } } })
    const failure = s.turns[0]!.failure
    expect(failure).toMatchObject({ reasonCode: "model_unavailable" })
    s = chatReducer(s, { type: "history", turns: [{ input: "hello", run: view({ runId: "r1", status: "failed" }) }, { input: "from quick ask", run: view({ runId: "r2", status: "completed", resultText: "ok" }) }] })
    expect(s.turns.map((t) => t.runId)).toEqual(["r1", "r2"])
    expect(s.turns[0]!.failure).toEqual(failure)
    // A turn this window never saw fail has only the history's word for it.
    expect(chatReducer(emptyChat, { type: "history", turns: [{ input: "x", run: view({ runId: "r9", status: "failed" }) }] }).turns[0]!.failure).toEqual({ code: "failed" })
  })
})

describe("composer keys", () => {
  const key = (over: Partial<Parameters<typeof shouldSend>[0]> = {}) => ({ key: "Enter", shiftKey: false, isComposing: false, ...over })
  test("Enter sends, Shift+Enter does not", () => {
    expect(shouldSend(key(), "hello", true)).toBe(true)
    expect(shouldSend(key({ shiftKey: true }), "hello", true)).toBe(false)
  })
  test("never while an IME is composing (isComposing, or the legacy keyCode 229)", () => {
    expect(shouldSend(key({ isComposing: true }), "你好", true)).toBe(false)
    expect(shouldSend(key({ keyCode: 229 }), "你好", true)).toBe(false)
  })
  test("not when disabled, empty, or another key", () => {
    expect(shouldSend(key(), "hello", false)).toBe(false)
    expect(shouldSend(key(), "   ", true)).toBe(false)
    expect(shouldSend(key({ key: "a" }), "hello", true)).toBe(false)
  })
})

const agent = (over: Partial<AgentView> = {}): AgentView => ({ ref: "o/a", ownerAccountId: "o", agentId: "a", name: "Assistant", enabled: true, owned: true, callable: true, ...over })
const conv = (id: string, last: number, busy = false): ConversationView => ({ id, agent: { ownerAccountId: "o", agentId: "a" }, title: `t-${id}`, runCount: 1, createdAt: 1, lastActivityAt: last, busy })

describe("app state", () => {
  test("agents: the first callable one is selected and kept across refreshes", () => {
    let s = appReducer(initialState, { type: "agents", agents: [agent({ ref: "x/n", callable: false }), agent()] })
    expect(s.selectedAgentRef).toBe("o/a")
    s = appReducer(s, { type: "agents", agents: [agent({ ref: "z/z", agentId: "z" }), agent()] })
    expect(s.selectedAgentRef).toBe("o/a")
  })

  test("selecting an Agent opens its one long-term conversation; earlier conversations are rows, the long-term one is not", () => {
    let s: AppState = appReducer(initialState, { type: "bots", bots: [{ id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: null, removable: false, hasKey: false }] })
    s = appReducer(s, { type: "agents", agents: [agent()] })
    expect(s.selectedConversation).toBe("agent.a")
    expect(s.drafts[0]).toMatchObject({ id: "agent.a", agentRef: "o/a", remote: true })
    expect(viewingEarlier(s)).toBe(false)
    s = appReducer(s, { type: "conversations", conversations: [conv("old", 10), conv("busy", 5, true), conv("agent.a", 500)] })
    expect(s.drafts).toEqual([])
    expect(conversationRows(s, 200).map((r) => [r.id, r.draft, r.busy])).toEqual([["old", false, false], ["busy", false, true]])
    // An earlier conversation can be read; back to the Agent returns to the long-term one.
    s = appReducer(s, { type: "select_conversation", id: "old" })
    expect(viewingEarlier(s)).toBe(true)
    s = appReducer(s, { type: "open_thread", now: 600 })
    expect(s.selectedConversation).toBe("agent.a")
    // Choosing the Agent again (from the rail) also returns to its conversation.
    s = appReducer(s, { type: "select_conversation", id: "old" })
    s = appReducer(s, { type: "select_agent", ref: "o/a" })
    expect(s.selectedConversation).toBe("agent.a")
  })

  test("the long-term conversation id fits the Agent API and is stable per Agent", () => {
    expect(agentThreadId({ ownerAccountId: "o", agentId: "3b9f721c-4ac7-4146-88d3-05868516aa74" })).toBe("agent.3b9f721c-4ac7-4146-88d3-05868516aa74")
    const long = "skills/research agent ✓".repeat(4)
    const odd = agentThreadId({ ownerAccountId: "o", agentId: long })
    expect(odd).toMatch(/^agent\.[A-Za-z0-9._-]{1,58}$/u)
    expect(odd).toBe(agentThreadId({ ownerAccountId: "o", agentId: long }))
    expect(odd).not.toBe(agentThreadId({ ownerAccountId: "other", agentId: long }))
    // Under a peer bot the id also names the bot, even for a plain Agent id.
    expect(agentThreadId({ ownerAccountId: "p", agentId: "main" }, "a2a-1")).not.toBe(agentThreadId({ ownerAccountId: "p", agentId: "main" }, "a2a-2"))
    expect(isAgentThread("agent.x")).toBe(true)
    expect(isAgentThread("qa-1")).toBe(false)
  })

  test("conversations of another Agent are not listed", () => {
    let s = appReducer(initialState, { type: "agents", agents: [agent()] })
    s = appReducer(s, { type: "conversations", conversations: [{ ...conv("x", 1), agent: { ownerAccountId: "o", agentId: "other" } }] })
    expect(conversationRows(s, 1)).toEqual([])
  })

  test("background/scheduled thread updates mark unselected Agents unread and clear when viewed", () => {
    const a1 = agent({ ref: "o/a", agentId: "a", name: "Alpha" })
    const a2 = agent({ ref: "o/b", agentId: "b", name: "Beta" })
    let s = appReducer(initialState, { type: "bots", bots: [{ id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: null, removable: false, hasKey: false }] })
    s = appReducer(s, { type: "agents", agents: [a1, a2] })
    // Initial baseline sets snapshots with zero unread indicators.
    s = appReducer(s, {
      type: "conversations",
      conversations: [
        { id: "agent.a", agent: { ownerAccountId: "o", agentId: "a" }, title: "Alpha", runCount: 2, createdAt: 100, lastActivityAt: 200, busy: false },
        { id: "agent.b", agent: { ownerAccountId: "o", agentId: "b" }, title: "Beta", runCount: 1, createdAt: 100, lastActivityAt: 150, busy: false },
      ],
    })
    expect(unreadAgentsOf(s).size).toBe(0)

    // Scheduled run arrives on unselected agent.b (runCount increases); selected agent.a also runs.
    s = appReducer(s, {
      type: "conversations",
      conversations: [
        { id: "agent.a", agent: { ownerAccountId: "o", agentId: "a" }, title: "Alpha", runCount: 3, createdAt: 100, lastActivityAt: 300, busy: false },
        { id: "agent.b", agent: { ownerAccountId: "o", agentId: "b" }, title: "Beta", runCount: 2, createdAt: 100, lastActivityAt: 400, busy: false },
      ],
    })
    expect([...unreadAgentsOf(s)]).toEqual(["o/b"])

    // Selecting Beta clears its unread indicator.
    s = appReducer(s, { type: "select_agent", ref: "o/b" })
    expect(unreadAgentsOf(s).size).toBe(0)

    // While viewing Settings, activity arriving on Beta marks Beta unread until returning to Chat.
    s = appReducer(s, { type: "show_view", view: "settings" })
    s = appReducer(s, {
      type: "conversations",
      conversations: [
        { id: "agent.b", agent: { ownerAccountId: "o", agentId: "b" }, title: "Beta", runCount: 3, createdAt: 100, lastActivityAt: 500, busy: false },
      ],
    })
    expect([...unreadAgentsOf(s)]).toEqual(["o/b"])
    s = appReducer(s, { type: "show_view", view: "chat" })
    expect(unreadAgentsOf(s).size).toBe(0)
  })
})

const status = (over: Partial<AppStatus> & { sidecar: AppStatus["sidecar"] }): AppStatus => ({ login: "ok", dataDir: null, shortcut: { accelerator: "CommandOrControl+Shift+Space", state: "registered" }, versions: { app: "0", sdk: "1.3.1", apiMajor: 1, apiRevision: 3 }, ...over })

describe("status line", () => {
  test("not installed says so, where it looked, and offers Retry", () => {
    const line = describeStatus(status({ sidecar: { state: "not_installed", searched: ["voxloom on PATH (3 directories)"] } }))
    expect(line).toMatchObject({ tone: "bad", retry: true, text: "VoxLoom is not installed." })
    expect(line.detail).toContain("voxloom on PATH (3 directories)")
  })
  test("missing model shows the add-provider fix, with the data dir when one is set; existing models with unset default asks to choose default", () => {
    const line = describeStatus(status({ sidecar: { state: "running", ready: { executor: "connected", model: "missing", agent: "Assistant" } }, dataDir: "/d" }))
    expect(line.tone).toBe("warn")
    expect(line.command).toBe('voxloom --data-dir "/d" provisions add-provider --provider ID --label TEXT --base-url URL --api-key KEY --models ID,ID')
    expect(line.detail).toContain("restart")
    const unsetDefault = describeStatus(status({ sidecar: { state: "running", ready: { executor: "connected", model: "missing", agent: "Assistant" } }, dataDir: "/d" }), { canAddModel: true, hasConfiguredModels: true })
    expect(unsetDefault).toMatchObject({ tone: "warn", chooseDefaultModel: true, retry: false })
    expect(unsetDefault.text).toContain("no default model is set yet")
    expect(unsetDefault.addModel).toBeUndefined()
    expect(unsetDefault.command).toBeUndefined()
  })
  test("running, attached, failed, not logged in", () => {
    expect(describeStatus(status({ sidecar: { state: "running", ready: { executor: "connected", model: "ready", agent: "Assistant" } } }))).toMatchObject({ tone: "ok", text: "VoxLoom is running · Agent: Assistant" })
    expect(describeStatus(status({ sidecar: { state: "attached" } })).text).toContain("already running")
    expect(describeStatus(status({ sidecar: { state: "failed", reason: "boom" } }))).toMatchObject({ tone: "bad", detail: "boom", retry: true })
    expect(describeStatus(status({ sidecar: { state: "running" }, login: "not_logged_in" })).command).toBe("voxloom login")
    expect(describeStatus(null).text).toBe("Starting…")
  })
})

describe("markdown", () => {
  test("raw HTML is escaped and dangerous links are not links", () => {
    const html = renderMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)> [a](javascript:alert(1)) [b](https://example.com) ![i](https://example.com/x.png)')
    expect(html).not.toContain("<script")
    expect(html).not.toContain("<img")
    expect(html).not.toContain('href="javascript')
    expect(html).toContain('href="https://example.com"')
  })
})

describe("chat reducer: a run view that is ahead of its events", () => {
  test("a run already failed when started still takes its reason from the events", () => {
    let s = run([{ type: "sending", key: "k1", input: "hi" }, { type: "started", key: "k1", run: view({ status: "failed" }) }])
    expect(s.turns[0]).toMatchObject({ status: "failed", failure: null })
    s = chatReducer(s, { type: "event", runId: "r1", event: ev(1, { kind: "terminal", code: "failed", reasonCode: "personal_model_unavailable" }) })
    expect(s.turns[0]!.failure?.reasonCode).toBe("personal_model_unavailable")
  })
  test("a run already completed when started shows its streamed answer once, and the final view does not add it again", () => {
    let s = run([{ type: "sending", key: "k1", input: "hi" }, { type: "started", key: "k1", run: view({ status: "completed", resultText: "Hello" }) }])
    s = run([
      { type: "event", runId: "r1", event: ev(1, { kind: "body.commit", outputId: "o", text: "Hello" }) },
      { type: "event", runId: "r1", event: ev(2, { kind: "terminal", code: "completed" }) },
      { type: "end", runId: "r1", run: view({ status: "completed", resultText: "Hello" }), error: null },
    ], s)
    expect(text(s.turns[0]!.answer)).toEqual(["answer:Hello"])
  })
  test("if the stream breaks, the final view supplies the answer and a generic failure", () => {
    const done = run([{ type: "sending", key: "k1", input: "hi" }, { type: "started", key: "k1", run: view({ status: "running" }) }, { type: "end", runId: "r1", run: view({ status: "completed", resultText: "From view" }), error: null }])
    expect(text(done.turns[0]!.answer)).toEqual(["answer:From view"])
    const failed = run([{ type: "sending", key: "k1", input: "hi" }, { type: "started", key: "k1", run: view() }, { type: "end", runId: "r1", run: view({ status: "failed" }), error: null }])
    expect(failed.turns[0]!.failure).toEqual({ code: "failed" })
  })
  test("an authoritative completion recovers a silent stream and releases the composer", () => {
    const s = run([
      { type: "sending", key: "k1", input: "read the paper" },
      { type: "started", key: "k1", run: view({ status: "running" }) },
      { type: "event", runId: "r1", event: ev(1, { kind: "body.commit", outputId: "progress", text: "I found the paper.", purpose: "progress" }) },
      { type: "event", runId: "r1", event: ev(2, { kind: "body.delta", outputId: "partial", delta: "Partial" }) },
      { type: "reconciled", run: view({ status: "completed", resultText: "Here are the findings." }) },
    ])
    expect(text(s.turns[0]!.answer)).toEqual(["progress:I found the paper.", "answer:Here are the findings."])
    expect(s.turns[0]).toMatchObject({ status: "completed", streamEnded: true, streamError: null })
    expect(composerGate(s).enabled).toBe(true)
    expect(runsToFollow(s)).toEqual([])
  })
})

test("an interruption snapshot keeps the previous prefix above the new turn even after a terminal event", () => {
  const prior = view({ status: "cancelled", resultText: "Already spoken." })
  const next = view({ runId: "r2", status: "running" })
  const state = run([
    { type: "sending", key: "one", input: "Original request" },
    { type: "started", key: "one", run: view({ status: "running" }) },
    { type: "event", runId: "r1", event: ev(1, { kind: "body.delta", outputId: "reply", delta: "Already" }) },
    { type: "event", runId: "r1", event: ev(2, { kind: "terminal", code: "cancelled" }) },
    { type: "end", runId: "r1", run: null, error: null },
    { type: "reconciled", run: prior },
    { type: "sending", key: "two", input: "New direction" },
    { type: "started", key: "two", run: next },
    { type: "event", runId: "r2", event: ev(1, { kind: "body.delta", outputId: "new", delta: "Following you." }) },
  ])
  expect(state.turns.map(turn => [turn.input, ...text(turn.answer)])).toEqual([
    ["Original request", "answer:Already spoken."],
    ["New direction", "answer~:Following you."],
  ])
  expect(runsToFollow(state)).toEqual(["r2"])
})
