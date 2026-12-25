import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
// @ts-expect-error The Node test project has no JSX option; Bun renders this component and the renderer project checks it.
import { BotRail } from "../src/renderer/components/BotRail.tsx"
import { applyCommit, applyDelta, applyReset, displayBlocks, emptyAnswer, finalText, hasAnswer, type AnswerState } from "../src/renderer/state/answer-stream.ts"
import { appReducer, conversationRows, initialState, unreadAgentsOf, viewingEarlier, viewingTopic, type AppAction, type AppState } from "../src/renderer/state/app-state.ts"
import { agentThreadId, createTopicThreadId, isAgentThread, isInteractiveThread, isTopicThread } from "../src/shared/agent-thread.ts"
import { activeTurn, cancellableTurn, chatGate, chatReducer, composerGate, emptyChat, nextQueued, retryDelay, runsToFollow, visibleTurns, type ChatAction, type ChatState } from "../src/renderer/state/chat.ts"
import { shouldSend } from "../src/renderer/state/composer.ts"
import { describeFailure, modelFixCommand } from "../src/renderer/state/failure.ts"
import { renderMarkdown } from "../src/renderer/state/markdown.ts"
// @ts-expect-error The Node test project has no JSX option; Bun renders this component and the renderer project checks it.
import { Chat } from "../src/renderer/components/Chat.tsx"
import { describeStatus } from "../src/renderer/state/status-text.ts"
import type { AgentExchangeView, AgentView, AppStatus, BotView, ConversationView, LoggedRunEvent, RunViewModel } from "../src/shared/model.ts"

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

  test("older runs with unknown outcomes do not intercept new messages", () => {
    const older = { input: "older", run: view({ runId: "older", status: "unknown" }) }
    const newest = { input: "newest", run: view({ runId: "newest", status: "completed" }) }
    const done = chatReducer(emptyChat, { type: "history", turns: [older, newest] })
    expect(done.turns[0]?.failure?.reasonCode).toBe("run_outcome_unknown")
    expect(activeTurn(done)).toBeNull()
    expect(runsToFollow(done)).toEqual([])
    const live = chatReducer(done, { type: "history", turns: [older, { ...newest, run: { ...newest.run, runId: "live", status: "running" } }] })
    expect(activeTurn(live)?.runId).toBe("live")
    const unknown = chatReducer(emptyChat, { type: "history", turns: [older] })
    expect(activeTurn(unknown)?.runId).toBe("older")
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

  test("approval queue: the chat input stays open and says the message will be queued", () => {
    const s = run([{ type: "event", runId: "r1", event: ev(1, { kind: "status", code: "waiting_approval" }) }], started())
    const gate = chatGate(s)
    expect(gate.enabled).toBe(true)
    expect(gate.canCancel).toBe(true)
    expect(gate.reason).toContain("queued")
    // Quick ask keeps its locked gate: it has no approval card and no queue.
    expect(composerGate(s).enabled).toBe(false)
  })

  test("approval queue: messages sent while waiting for approval are held, then released once the run works again", () => {
    let s = run([{ type: "event", runId: "r1", event: ev(1, { kind: "status", code: "waiting_approval" }) }], started())
    s = run([
      { type: "queued", id: "q1", input: "also check the tests", at: 10 },
      { type: "queued", id: "q2", input: "and the docs", at: 11 },
    ], s)
    expect(s.queued?.map(item => item.input)).toEqual(["also check the tests", "and the docs"])
    // Held while the approval is open, while a question is open, and while the next run is still starting.
    expect(nextQueued(s)).toBeNull()
    const asked = chatReducer(s, { type: "event", runId: "r1", event: ev(2, { kind: "question", text: "Which?" }) })
    expect(nextQueued(asked)).toBeNull()
    // The approval resolves: the oldest queued message is next; taking it leaves the rest in order.
    s = chatReducer(s, { type: "run", run: view({ status: "running", revision: 4 }) })
    expect(nextQueued(s)?.id).toBe("q1")
    s = chatReducer(s, { type: "dequeued", id: "q1" })
    expect(nextQueued(s)?.id).toBe("q2")
    s = chatReducer(s, { type: "dequeued", id: "q2" })
    expect(nextQueued(s)).toBeNull()
    expect(s.queued ?? []).toEqual([])
  })

  test("approval queue: with no active run the queued message goes right away; a history reload keeps the queue", () => {
    let s = run([{ type: "queued", id: "q1", input: "next topic", at: 10 }], started())
    s = chatReducer(s, { type: "event", runId: "r1", event: ev(1, { kind: "terminal", code: "completed" }) })
    expect(nextQueued(s)?.id).toBe("q1")
    const reloaded = chatReducer(s, { type: "history", turns: [{ input: "hi", run: view({ status: "completed", resultText: "Done." }) }] })
    expect(reloaded.queued?.map(item => item.id)).toEqual(["q1"])
  })

  test("approval queue: queued messages render as pending user bubbles", () => {
    const s = run([
      { type: "event", runId: "r1", event: ev(1, { kind: "status", code: "waiting_approval" }) },
      { type: "queued", id: "q1", input: "also check the tests", at: 10 },
    ], started())
    const html = renderToStaticMarkup(createElement(Chat, {
      chat: s, agentName: "A", agentIcon: "spark", status: null, busyKeys: new Set(),
      actions: { reply: async () => true, loadApprovals: () => undefined, decide: async () => ({ consoleOnly: false }), reload: () => undefined, openInFlybots: () => undefined },
    }))
    expect(html).toContain("also check the tests")
    expect(html).toContain("data-queued")
  })

  test("a message the engine did not take keeps its place and is offered again, without a Stop", () => {
    let s = run([
      { type: "queued", id: "q1", input: "first", at: 10, hold: "retry" },
      { type: "queued", id: "q2", input: "second", at: 11 },
    ], started())
    // Not offered in a loop while the run works, and the later message does not overtake it.
    expect(nextQueued(s)).toBeNull()
    s = chatReducer(s, { type: "queue_due", id: "q1" })
    expect(nextQueued(s)?.id).toBe("q1")
    // Refused once more: same place, one more attempt, a longer pause.
    s = run([{ type: "queue_status", id: "q1", status: "sending" }, { type: "queued", id: "q1", input: "first", at: 10, hold: "retry" }], s)
    expect(s.queued).toEqual([{ id: "q1", input: "first", at: 10, hold: "retry", attempts: 2 }, { id: "q2", input: "second", at: 11 }])
    expect([1, 2, 3, 9].map(retryDelay)).toEqual([1_000, 2_000, 4_000, 30_000])
    // The run ends first: it goes at once as the next message.
    s = chatReducer(s, { type: "event", runId: "r1", event: ev(1, { kind: "terminal", code: "completed" }) })
    expect(nextQueued(s)?.id).toBe("q1")
  })

  test("a backend without mid-turn input gets the message when the turn ends; an engine still closing the last run gets it after a pause", () => {
    let s = chatReducer(started(), { type: "queued", id: "q1", input: "next", at: 10, hold: "end" })
    expect(nextQueued(s)).toBeNull()
    s = chatReducer(s, { type: "event", runId: "r1", event: ev(1, { kind: "terminal", code: "completed" }) })
    expect(nextQueued(s)?.id).toBe("q1")
    s = chatReducer(s, { type: "queued", id: "q1", input: "next", at: 10, hold: "busy" })
    expect(nextQueued(s)).toBeNull()
    expect(nextQueued(chatReducer(s, { type: "queue_due", id: "q1" }))?.id).toBe("q1")
    expect(chatReducer(s, { type: "queue_due", id: "gone" })).toBe(s)
  })

  test("steering: a refused message on a run that never settles stops blocking the next one", () => {
    // The engine said it did not take the message and the run never reached a final state: the turn steps aside.
    const refused = chatReducer(started(), { type: "superseded", runId: "r1" })
    expect(activeTurn(refused)).toBeNull()
    expect(cancellableTurn(refused)?.runId).toBe("r1")
    expect(composerGate(refused).enabled).toBe(true)
    expect(composerGate(refused).canCancel).toBe(true)
    expect(chatGate(refused).canCancel).toBe(true)
    expect(runsToFollow(refused)).toEqual([])
    expect(refused.turns[0]).toMatchObject({ status: "running", superseded: true, streamEnded: true })
    // The message then goes out as a new run, which becomes the active turn.
    const sent = run([{ type: "sending", key: "k2", input: "again" }, { type: "started", key: "k2", run: view({ runId: "r2" }) }], refused)
    expect(activeTurn(sent)?.runId).toBe("r2")
    // The engine may still own the old run: its events cannot make the old turn block sending again.
    const late = chatReducer(sent, { type: "event", runId: "r1", event: ev(9, { kind: "stage", code: "reply_started" }) })
    expect(activeTurn(late)?.runId).toBe("r2")
    expect(late.turns[0]).toMatchObject({ status: "running", superseded: true })
    // A reload that still reports the old run as running keeps it stepped aside.
    const reloaded = chatReducer(late, { type: "history", turns: [{ input: "hi", run: view({ runId: "r1", status: "running", revision: 2 }) }, { input: "again", run: view({ runId: "r2", status: "running" }) }] })
    expect(activeTurn(reloaded)?.runId).toBe("r2")
    expect(reloaded.turns[0]).toMatchObject({ superseded: true })
    // When the engine reports the old run's final state, the turn takes it and is no longer marked.
    const settled = chatReducer(reloaded, { type: "settled", runId: "r1", run: view({ runId: "r1", status: "completed", revision: 3, resultText: "Done." }) })
    expect(settled.turns[0]).toMatchObject({ status: "completed" })
    expect(settled.turns[0]?.superseded).toBeUndefined()
    expect(text(settled.turns[0]!.answer)).toEqual(["answer:Done."])
    // A run that is not final never clears the mark.
    const stillRunning = chatReducer(reloaded, { type: "settled", runId: "r1", run: view({ runId: "r1", status: "running", revision: 3 }) })
    expect(stillRunning.turns[0]).toMatchObject({ superseded: true })
  })

  test("steering: a finished turn is never marked as stepped aside", () => {
    const done = chatReducer(started(), { type: "event", runId: "r1", event: ev(1, { kind: "terminal", code: "completed" }) })
    expect(chatReducer(done, { type: "superseded", runId: "r1" }).turns[0]?.superseded).toBeUndefined()
    expect(chatReducer(done, { type: "superseded", runId: "r1" })).toBe(done)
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

  test("history started before a live question leaves its choices, stream and cursor intact", () => {
    const request = Symbol()
    const question = ev(2, { kind: "question", text: "Where?", interaction: { choices: ["Local", "Remote"] } })
    const state = run([
      { type: "event", runId: "r1", event: ev(1, { kind: "body.delta", outputId: "o", delta: "Checking…" }) },
      { type: "history_started", request },
      { type: "event", runId: "r1", event: question },
      { type: "history", request, turns: [{ input: "hello", run: view({ status: "running" }) }] },
      { type: "event", runId: "r1", event: question },
    ], started())
    expect(state.turns[0]).toMatchObject({ status: "waiting_input", question: { text: "Where?", choices: ["Local", "Remote"] }, lastReadSeq: 2 })
    expect(text(state.turns[0]!.answer)).toEqual(["answer~:Checking…"])
    expect(runsToFollow(state)).toEqual(["r1"])
  })

  test("older running history cannot dismiss live approval or replace its details with a partial snapshot", () => {
    const older = Symbol()
    const partial = Symbol()
    const approval = { approvalId: "approve-one", target: "Move data", consoleOnly: false }
    const asked = view({ status: "waiting_for_approval", revision: 2, approvals: [approval] })
    const state = run([
      { type: "history_started", request: older },
      { type: "event", runId: "r1", event: ev(2, { kind: "status", code: "waiting_approval" }) },
      { type: "run", run: asked },
      { type: "history", request: older, turns: [{ input: "hello", run: view({ status: "running" }) }] },
      { type: "history_started", request: partial },
      { type: "history", request: partial, turns: [{ input: "hello", run: { ...asked, approvals: [] } }] },
    ], started())
    expect(state.turns[0]).toMatchObject({ status: "waiting_approval", approvalSignal: 2, run: { approvals: [approval] } })
  })

  test("a newer approval revision never inherits approvals from an earlier wait", () => {
    const request = Symbol()
    const approval = { approvalId: "earlier", target: "Earlier operation", consoleOnly: false }
    const state = run([
      { type: "run", run: view({ status: "waiting_for_approval", revision: 2, approvals: [approval] }) },
      { type: "history_started", request },
      { type: "history", request, turns: [{ input: "hello", run: view({ status: "waiting_for_approval", revision: 3 }) }] },
      { type: "run", run: view({ status: "waiting_for_approval", revision: 2, approvals: [approval] }) },
    ], started())
    expect(state.turns[0]).toMatchObject({ status: "waiting_approval", run: { revision: 3, approvals: [] } })
  })

  test("a later waiting revision never offers choices from an already known earlier question", () => {
    const request = Symbol()
    const state = run([
      { type: "run", run: view({ status: "waiting_for_input", question: "Which?", revision: 2 }) },
      { type: "event", runId: "r1", event: ev(1, { kind: "question", text: "Which?", interaction: { choices: ["A", "B"] } }) },
      { type: "history_started", request },
      { type: "history", request, turns: [{ input: "hello", run: view({ status: "waiting_for_input", question: "Which?", revision: 4 }) }] },
    ], started())
    expect(state.turns[0]?.question).toEqual({ text: "Which?", choices: [] })
  })

  test("fresh history keeps the matching question's choices, then accepts a genuine resume", () => {
    const matching = Symbol()
    const resumed = Symbol()
    let state = run([
      { type: "event", runId: "r1", event: ev(1, { kind: "question", text: "Which?", interaction: { choices: ["A", "B"] } }) },
      { type: "history_started", request: matching },
      { type: "history", request: matching, turns: [{ input: "hello", run: view({ status: "waiting_for_input", question: "Which?", revision: 2 }) }] },
    ], started())
    expect(state.turns[0]?.question?.choices).toEqual(["A", "B"])
    state = run([
      { type: "history_started", request: resumed },
      { type: "history", request: resumed, turns: [{ input: "hello", run: view({ status: "running", revision: 3 }) }] },
    ], state)
    expect(state.turns[0]).toMatchObject({ status: "running", question: null, run: { revision: 3 } })
  })

  test("a confirmed terminal snapshot settles a wait even when the question arrived during the read", () => {
    const request = Symbol()
    const state = run([
      { type: "history_started", request },
      { type: "event", runId: "r1", event: ev(1, { kind: "question", text: "Which?" }) },
      { type: "history", request, turns: [{ input: "hello", run: view({ status: "completed", resultText: "Approved elsewhere.", revision: 3 }) }] },
    ], started())
    expect(state.turns[0]).toMatchObject({ status: "completed", question: null })
    expect(text(state.turns[0]!.answer)).toEqual(["answer:Approved elsewhere."])
    expect(runsToFollow(state)).toEqual([])
  })

  test("an incomplete terminal history does not detach before the live stream's first answer", () => {
    const request = Symbol()
    let state = run([
      { type: "history_started", request },
      { type: "history", request, turns: [{ input: "hello", run: view({ status: "completed", revision: 2 }) }] },
    ], started())
    expect(state.turns[0]?.status).toBe("completed")
    expect(runsToFollow(state)).toEqual(["r1"])
    state = run([
      { type: "event", runId: "r1", event: ev(1, { kind: "body.commit", outputId: "only", text: "The only answer." }) },
      { type: "end", runId: "r1", run: null, error: null },
    ], state)
    expect(text(state.turns[0]!.answer)).toEqual(["answer:The only answer."])
    expect(runsToFollow(state)).toEqual([])
  })

  test("an actual failed outcome replaces a synthetic unknown failure from earlier history", () => {
    const old = { input: "past", run: view({ status: "unknown" }) }
    const next = { input: "recent", run: view({ runId: "r2", status: "completed" }) }
    const request = Symbol()
    const state = run([
      { type: "history", turns: [old, next] },
      { type: "history_started", request },
      { type: "history", request, turns: [{ ...old, run: { ...old.run, status: "failed", revision: 2 } }, next] },
    ])
    expect(state.turns[0]?.failure).toEqual({ code: "failed" })
  })

  test("an older history response cannot undo newer accepted history or a terminal event missing from its snapshot", () => {
    const older = Symbol()
    const newer = Symbol()
    const partial = Symbol()
    let state = run([
      { type: "history_started", request: older },
      { type: "history_started", request: newer },
      { type: "history", request: newer, turns: [{ input: "hello", run: view({ status: "waiting_for_input", question: "Current?", revision: 2 }) }] },
      { type: "history", request: older, turns: [{ input: "hello", run: view({ status: "running" }) }] },
    ], started())
    expect(state.turns[0]).toMatchObject({ status: "waiting_input", question: { text: "Current?" } })
    state = run([
      { type: "history_started", request: partial },
      { type: "event", runId: "r1", event: ev(1, { kind: "terminal", code: "completed" }) },
      { type: "history", request: partial, turns: [] },
    ], state)
    expect(state.turns[0]?.status).toBe("completed")
  })

  test("the latest read can recover an ended stream, and a failed read leaves the current projection alone", () => {
    const failed = Symbol()
    const recovery = Symbol()
    const state = run([
      { type: "end", runId: "r1", run: null, error: { code: "unavailable", message: "Lost stream." } },
      { type: "history_started", request: failed },
      { type: "history_failed", request: failed },
    ], started())
    expect(state.turns[0]).toMatchObject({ streamEnded: true, streamError: { message: "Lost stream." } })
    const recovered = run([
      { type: "history_started", request: recovery },
      { type: "history", request: recovery, turns: [{ input: "hello", run: view({ status: "running", revision: 2 }) }] },
    ], state)
    expect(recovered.turns[0]).toMatchObject({ streamEnded: false, streamError: null })
    expect(runsToFollow(recovered)).toEqual(["r1"])
  })

  test("cancel: the request is reflected, the terminal event ends the turn as cancelled", () => {
    let s = chatReducer(started(), { type: "run", run: view({ cancellationRequested: true }) })
    expect(composerGate(s).canCancel).toBe(false) // already asked
    expect(composerGate(s).cancelling).toBe(true)
    expect(chatGate(s).cancelling).toBe(true)
    s = chatReducer(s, { type: "event", runId: "r1", event: ev(1, { kind: "terminal", code: "cancelled" }) })
    expect(s.turns[0]).toMatchObject({ status: "cancelled", failure: null })
    expect(chatGate(s)).toEqual({ enabled: true, reason: null, canCancel: false })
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
const loom: BotView = { id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: null, removable: false, hasKey: false }
const peer: BotView = { ...loom, id: "peer", name: "Peer" }
const withAgent = () => appReducer(appReducer(initialState, { type: "bots", bots: [loom, peer] }), { type: "agents_read", botId: "voxloom", result: { ok: true, value: [agent()] } })

describe("app state", () => {
  test("closing-run send starts fresh only after explicit rejection and a terminal status", async () => {
    const { finishedAfterRejection } = await import("../src/renderer/state/run-input.ts")
    const read = async (status: RunViewModel["status"]) => ({ ok: true as const, value: view({ status }) })
    let reads = 0
    expect(await finishedAfterRejection({ ok: true, value: "deferred" }, () => read(++reads === 1 ? "running" : "completed"))).toEqual(view({ status: "completed" }))
    expect(reads).toBe(2)
    expect(await finishedAfterRejection({ ok: true, value: "unsupported" }, () => read("running"))).toBeNull()
    const unexpected = () => { throw new Error("This receipt must never trigger a retry") }
    expect(await finishedAfterRejection({ ok: true, value: "accepted" }, unexpected)).toBeNull()
    expect(await finishedAfterRejection({ ok: false, error: { code: "unavailable", message: "Connection lost" } }, unexpected)).toBeNull()
  })

  test("a refused steer that never settles is handled safely without losing the Stop button on busy conversations", async () => {
    const { resolveRejectedSteer, steerRecovery } = await import("../src/renderer/state/run-input.ts")
    const read = async (status: RunViewModel["status"]) => ({ ok: true as const, value: view({ status }) })
    const unexpected = () => { throw new Error("This receipt must never trigger a retry") }
    // The run finished after all: the caller applies its final view and sends the message anew.
    expect(await steerRecovery({ ok: true, value: "deferred" }, () => read("completed"))).toEqual({ kind: "reconciled", run: view({ status: "completed" }) })
    // Deferred + still running -> candidate for supersede; unsupported + still running -> explicitly unsupported.
    expect(await steerRecovery({ ok: true, value: "deferred" }, () => read("running"))).toEqual({ kind: "superseded" })
    expect(await steerRecovery({ ok: true, value: "unsupported" }, () => read("running"))).toEqual({ kind: "unsupported" })
    // The run cannot be read any more (the engine no longer knows it): nothing was delivered, so it is still superseded.
    expect(await steerRecovery({ ok: true, value: "deferred" }, async () => ({ ok: false as const, error: { code: "not_found", message: "No such run" } }))).toEqual({ kind: "superseded" })
    // Delivery could not be confirmed: it may already have been delivered, so it is never sent again from here.
    expect(await steerRecovery({ ok: false, error: { code: "unavailable", message: "Connection lost" } }, unexpected)).toEqual({ kind: "unknown" })
    expect(await steerRecovery({ ok: true, value: "accepted" }, unexpected)).toEqual({ kind: "unknown" })

    // Regression: when the engine still holds the conversation busy (409 conversation_busy), resolveRejectedSteer
    // must NOT supersede the active turn — keeping the Stop button visible and avoiding the false "sent as new round" banner.
    const busy = async () => ({ ok: false as const, error: { code: "conversation_busy", message: "busy" } })
    expect(await resolveRejectedSteer({ ok: true, value: "unsupported" }, () => read("running"), busy)).toEqual({ kind: "still_busy", reason: "unsupported" })
    expect(await resolveRejectedSteer({ ok: true, value: "deferred" }, () => read("running"), busy)).toEqual({ kind: "still_busy", reason: "deferred" })
    // Only when a replacement run actually starts does resolveRejectedSteer report superseded_started.
    const replacement = view({ runId: "r2", status: "running" })
    expect(await resolveRejectedSteer({ ok: true, value: "deferred" }, () => read("running"), async () => ({ ok: true as const, value: replacement }))).toEqual({ kind: "superseded_started", run: replacement })
    expect(await resolveRejectedSteer({ ok: true, value: "unsupported" }, () => read("running"), async () => ({ ok: true as const, value: replacement }))).toEqual({ kind: "superseded_started", run: replacement })
    // Reconciled runs settle before any replacement attempt.
    expect(await resolveRejectedSteer({ ok: true, value: "deferred" }, () => read("completed"), unexpected)).toEqual({ kind: "reconciled", run: view({ status: "completed" }) })
  })

  test("a late import refresh changes only its source bot and a later Bot choice wins", () => {
    const imported = agent({ ref: "o/imported", agentId: "imported" })
    const bravo = agent({ ref: "peer/bravo", ownerAccountId: "peer", agentId: "bravo" })
    let state = withAgent()
    const intent = state.navigation
    state = appReducer(state, { type: "select_bot", id: peer.id })
    state = appReducer(state, { type: "agents_read", botId: peer.id, result: { ok: true, value: [bravo] } })
    const before = state.selectedConversation
    state = appReducer(state, { type: "agents_read", botId: loom.id, result: { ok: true, value: [agent(), imported] } })
    state = appReducer(state, { type: "open_discovered_agent", botId: loom.id, ref: imported.ref, navigation: intent, now: 1 })
    expect(state).toMatchObject({ selectedBotId: peer.id, selectedAgentRef: bravo.ref, selectedConversation: before, agents: [bravo] })
    expect(state.railGroups[loom.id]?.agents).toEqual([agent(), imported])
    expect(state.botOf[before!]).toBe(peer.id)
  })

  test("each explicit navigation invalidates an import open, including leaving and returning to the same Bot", () => {
    const imported = agent({ ref: "o/imported", agentId: "imported" })
    const charlie = agent({ ref: "o/charlie", agentId: "charlie" })
    const origin = appReducer(withAgent(), { type: "agents_read", botId: loom.id, result: { ok: true, value: [agent(), charlie] } })
    const intent = origin.navigation
    const navigations: AppAction[][] = [
      [{ type: "select_agent", ref: charlie.ref }],
      [{ type: "select_bot", id: peer.id }, { type: "select_bot", id: loom.id }],
      [{ type: "show_view", view: "settings" }],
      [{ type: "select_group", botId: loom.id, groupId: "group-2" }],
      [{ type: "select_conversation", id: "earlier" }],
    ]
    for (const actions of navigations) {
      let current = actions.reduce(appReducer, origin)
      current = appReducer(current, { type: "agents_read", botId: loom.id, result: { ok: true, value: [agent(), charlie, imported] } })
      const opened = appReducer(current, { type: "open_discovered_agent", botId: loom.id, ref: imported.ref, navigation: intent, now: 1 })
      expect(opened).toBe(current)
    }
  })

  test("an unchanged discovery intent opens the exact Agent on its host after a successful list", () => {
    const imported = agent({ ref: "o/imported", agentId: "imported" })
    const origin = withAgent()
    const action = { type: "open_discovered_agent", botId: peer.id, ref: imported.ref, navigation: origin.navigation, now: 1 } as const
    expect(appReducer(origin, action)).toBe(origin)
    const updated = appReducer(origin, { type: "agents_read", botId: peer.id, result: { ok: true, value: [imported] } })
    expect(appReducer(updated, action)).toMatchObject({
      selectedBotId: peer.id, selectedAgentRef: imported.ref, selectedConversation: agentThreadId(imported, peer.id),
    })
  })

  test("an imported Bot receipt adds the Bot without overriding navigation", () => {
    const origin = withAgent()
    const imported = { ...peer, id: "other", name: "Imported Bot" }
    const navigated = appReducer(origin, { type: "show_view", view: "network" })
    const receipt = { type: "bot_imported", bot: imported, navigation: origin.navigation } as const
    expect(appReducer(navigated, receipt)).toMatchObject({ view: "network", selectedBotId: loom.id, bots: [loom, peer, imported] })
    expect(appReducer(origin, receipt)).toMatchObject({ view: "chat", selectedBotId: imported.id })
  })

  test("a failed Agent refresh leaves the current Agent and its conversation available", () => {
    const before = withAgent()
    const error = { code: "unavailable", message: "Refresh interrupted" }
    const after = appReducer(before, { type: "agents_read", botId: "voxloom", result: { ok: false, error } })
    expect(after.agents).toEqual(before.agents)
    expect(after.selectedConversation).toBe(before.selectedConversation)
    expect(after.railGroups.voxloom).toEqual({ agents: before.agents, error })
  })

  test("agents: the first callable one is selected and kept across refreshes", () => {
    let s = appReducer(appReducer(initialState, { type: "bots", bots: [loom, peer] }), { type: "agents_read", botId: "voxloom", result: { ok: true, value: [agent({ ref: "x/n", callable: false }), agent()] } })
    expect(s.selectedAgentRef).toBe("o/a")
    s = appReducer(s, { type: "agents_read", botId: "voxloom", result: { ok: true, value: [agent({ ref: "z/z", agentId: "z" }), agent()] } })
    expect(s.selectedAgentRef).toBe("o/a")
  })

  test("selecting an Agent opens its one long-term conversation; earlier conversations are rows, the long-term one is not", () => {
    let s: AppState = appReducer(initialState, { type: "bots", bots: [{ id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: null, removable: false, hasKey: false }] })
    s = appReducer(s, { type: "agents_read", botId: "voxloom", result: { ok: true, value: [agent()] } })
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
    // The main computer's engine has another bot id in every Flybots; its Agents have one conversation all the same.
    for (const agentId of ["3b9f721c-4ac7-4146-88d3-05868516aa74", long]) {
      const ref = { ownerAccountId: "o", agentId }
      expect(agentThreadId(ref, "home-laptop")).toBe(agentThreadId(ref, "home-studio"))
      expect(agentThreadId(ref, "srv-1")).not.toBe(agentThreadId(ref, "home-laptop"))
    }
    expect(isAgentThread("agent.x")).toBe(true)
    expect(isAgentThread("qa-1")).toBe(false)
    const topicId = createTopicThreadId()
    expect(topicId).toMatch(/^topic\.[A-Za-z0-9._-]{1,58}$/u)
    expect(isTopicThread(topicId)).toBe(true)
    expect(isAgentThread(topicId)).toBe(false)
    expect(isInteractiveThread(topicId)).toBe(true)
    expect(isInteractiveThread("old-conv")).toBe(false)
  })

  test("new_topic starts a fresh interactive topic while keeping legacy earlier conversations read-only", () => {
    let s: AppState = appReducer(initialState, { type: "bots", bots: [loom] })
    s = appReducer(s, { type: "agents_read", botId: "voxloom", result: { ok: true, value: [agent()] } })
    expect(s.selectedConversation).toBe("agent.a")
    expect(viewingTopic(s)).toBe(false)
    expect(viewingEarlier(s)).toBe(false)
    s = appReducer(s, { type: "new_topic", id: "topic.1234abcd", now: 1000 })
    expect(s.selectedConversation).toBe("topic.1234abcd")
    expect(viewingTopic(s)).toBe(true)
    expect(viewingEarlier(s)).toBe(false)
    expect(s.drafts.find((d) => d.id === "topic.1234abcd")).toMatchObject({ botId: "voxloom", agentRef: "o/a" })
    // Returning to main thread switches back to agent.a
    s = appReducer(s, { type: "open_thread", now: 1100 })
    expect(s.selectedConversation).toBe("agent.a")
    expect(viewingTopic(s)).toBe(false)
  })

  test("conversations of another Agent are not listed", () => {
    let s = appReducer(appReducer(initialState, { type: "bots", bots: [loom, peer] }), { type: "agents_read", botId: "voxloom", result: { ok: true, value: [agent()] } })
    s = appReducer(s, { type: "conversations", conversations: [{ ...conv("x", 1), agent: { ownerAccountId: "o", agentId: "other" } }] })
    expect(conversationRows(s, 1)).toEqual([])
  })

  test("background/scheduled thread updates mark unselected Agents unread and clear when viewed", () => {
    const a1 = agent({ ref: "o/a", agentId: "a", name: "Alpha" })
    const a2 = agent({ ref: "o/b", agentId: "b", name: "Beta" })
    let s = appReducer(initialState, { type: "bots", bots: [{ id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: null, removable: false, hasKey: false }] })
    s = appReducer(s, { type: "agents_read", botId: "voxloom", result: { ok: true, value: [a1, a2] } })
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

  test("the conversation from before a server became the main computer is kept as an earlier, read-only one", () => {
    const home = { ...loom, id: "home-1" }
    const former = agentThreadId(agent(), "srv-1"), shared = agentThreadId(agent(), home.id)
    let s = appReducer(initialState, { type: "bots", bots: [home] })
    s = appReducer(s, { type: "agents_read", botId: home.id, result: { ok: true, value: [agent()] } })
    s = appReducer(s, { type: "select_agent", ref: agent().ref })
    s = appReducer(s, { type: "conversations", conversations: [conv(former, 10), conv(shared, 20)] })
    expect(s.selectedConversation).toBe(shared)
    expect(viewingEarlier(s)).toBe(false)
    expect(conversationRows(s, 100).map((row) => row.id)).toEqual([former])
    expect(viewingEarlier(appReducer(s, { type: "select_conversation", id: former }))).toBe(true)
  })

  test("a scheduled reply finishing on another bot leaves the selected bot's list and identical Agent ref alone", () => {
    let s = appReducer(withAgent(), { type: "agents_read", botId: peer.id, result: { ok: true, value: [agent()] } })
    s = appReducer(s, { type: "conversations", conversations: [conv("old", 10)] })
    const remoteThread = agentThreadId(agent(), peer.id)
    s = appReducer(s, { type: "conversations", botId: peer.id, conversations: [conv(remoteThread, 30, true)] })
    expect(s.unreadByBot[peer.id] ?? []).toEqual([])
    s = appReducer(s, { type: "conversations", botId: peer.id, conversations: [conv(remoteThread, 30)] })
    expect(s.unreadByBot[peer.id]).toEqual(["o/a"])
    expect(unreadAgentsOf(s).size).toBe(0)
    expect(s.conversations.map(row => row.id)).toEqual(["old"])
    s = appReducer(s, { type: "select_bot", id: peer.id })
    expect([...unreadAgentsOf(s)]).toEqual(["o/a"])
    s = appReducer(s, { type: "select_agent", ref: "o/a" })
    expect(unreadAgentsOf(s).size).toBe(0)
  })

  test("opening and dismissing Settings keeps the current workspace; a quick-ask target dismisses it", () => {
    const network = appReducer(withAgent(), { type: "show_view", view: "network" })
    const opened = appReducer(network, { type: "show_view", view: "settings" })
    expect(opened).toMatchObject({ view: "network", settingsOpen: true })
    expect(appReducer(opened, { type: "close_settings" })).toMatchObject({ view: "network", settingsOpen: false })
    const target = { botId: loom.id, agent: { ownerAccountId: "o", agentId: "a" }, conversationId: "earlier" }
    expect(appReducer(opened, { type: "open_target", target, now: 20 })).toMatchObject({ view: "chat", settingsOpen: false })
  })

  test("Agent selection in Settings and quick ask opening an earlier conversation preserve the unread thread", () => {
    let s = appReducer(withAgent(), { type: "conversations", conversations: [conv("agent.a", 10)] })
    s = appReducer(s, { type: "show_view", view: "settings" })
    s = appReducer(s, { type: "conversations", conversations: [conv("agent.a", 20)] })
    s = appReducer(s, { type: "select_agent", ref: "o/a" })
    expect([...unreadAgentsOf(s)]).toEqual(["o/a"])
    s = appReducer(s, { type: "open_target", target: { botId: loom.id, agent: { ownerAccountId: "o", agentId: "a" }, conversationId: "old" }, now: 20 })
    expect([...unreadAgentsOf(s)]).toEqual(["o/a"])
    s = appReducer(s, { type: "open_thread", now: 20 })
    expect(unreadAgentsOf(s).size).toBe(0)
  })

  test("a group view preserves scheduled replies on the hidden Agent thread", () => {
    let s = appReducer(withAgent(), { type: "conversations", conversations: [conv("agent.a", 10)] })
    s = appReducer(s, { type: "select_group", botId: loom.id, groupId: "group" })
    s = appReducer(s, { type: "conversations", conversations: [conv("agent.a", 20)] })
    expect([...unreadAgentsOf(s)]).toEqual(["o/a"])
    s = appReducer(s, { type: "show_view", view: "chat" })
    expect([...unreadAgentsOf(s)]).toEqual(["o/a"])
    s = appReducer(s, { type: "select_agent", ref: "o/a" })
    expect(unreadAgentsOf(s).size).toBe(0)
  })

  test("exchange receipts mark a background Agent unread only for new long-term thread activity", () => {
    const beta = agent({ ref: "o/b", agentId: "b" })
    let s = appReducer(withAgent(), { type: "agents_read", botId: "voxloom", result: { ok: true, value: [agent(), beta] } })
    const receipt: AgentExchangeView = { id: "receipt", direction: "incoming", conversationId: null, peerRef: "o/a", peerName: "Alpha", firstAt: 1, lastAt: 1, count: 1, state: "completed", request: null, result: null, question: null, childRunId: null }
    const poll = (exchanges: AgentExchangeView[]) => { s = appReducer(s, { type: "agent_exchanges", botId: loom.id, agent: beta, exchanges }) }
    poll([receipt])
    expect(unreadAgentsOf(s).size).toBe(0)
    poll([receipt, { ...receipt, id: "earlier", conversationId: "old" }])
    expect(unreadAgentsOf(s).size).toBe(0)
    const update = { ...receipt, count: 2, lastAt: 2 }
    poll([update])
    expect([...unreadAgentsOf(s)]).toEqual(["o/b"])
    s = appReducer(s, { type: "select_agent", ref: beta.ref })
    expect(unreadAgentsOf(s).size).toBe(0)
    poll([{ ...update, id: "while-reading" }, update])
    s = appReducer(s, { type: "select_agent", ref: "o/a" })
    poll([{ ...update, id: "while-reading" }, update])
    expect(unreadAgentsOf(s).size).toBe(0)
  })

  test("the rail shows unread on the background bot and only on its matching Agent row", () => {
    const noop = () => {}
    const groups = { [loom.id]: { agents: [agent({ name: "Local Agent" })], error: null }, [peer.id]: { agents: [agent({ name: "Flyclaw" }), agent({ name: "SLA", ref: "o/sla", agentId: "sla" })], error: null } }
    const html = renderToStaticMarkup(createElement(BotRail, {
      bots: [loom, peer], selectedBotId: loom.id, groups, selectedRef: "o/a", status: null, unreadByBot: { [peer.id]: ["o/sla"] },
      onSelectBot: noop, onReadGroup: async () => {}, onReadThreads: async () => {}, onSelect: noop, onExport: noop, onPublish: noop, sharing: null, onImport: noop, onNewAgent: noop,
    }))
    const row = (name: string) => html.split("</button>").find(button => button.includes(`>${name}</span>`))
    expect(row("Flyclaw")).toBeDefined()
    expect(row("Flyclaw")).not.toMatch(/unread|New activity/u)
    expect(row("Local Agent")).not.toMatch(/unread|New activity/u)
    expect(row("SLA")).toContain('aria-label="New activity"')
    expect(html.match(/aria-label="New activity"/gu)).toHaveLength(1)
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
    expect(describeStatus(status({ sidecar: { state: "running", ready: { executor: "connected", model: "ready", agent: "Assistant" } } }))).toMatchObject({ tone: "ok", text: "VoxLoom is running" })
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

describe("routine turns in chat state", () => {
  test("routine turns keep empty input, stay followable while running, and do not block interactive messaging", () => {
    const runningRoutine = view({ runId: "rt-1", status: "running", input: "" })
    const state = chatReducer(emptyChat, {
      type: "history",
      turns: [{ input: "raw prompt should be dropped", origin: "routine", run: runningRoutine }],
    })
    expect(state.turns[0]).toMatchObject({ runId: "rt-1", origin: "routine", input: "", status: "running" })
    expect(runsToFollow(state)).toEqual(["rt-1"])
    expect(activeTurn(state)).toBeNull()
    expect(composerGate(state)).toEqual({ enabled: true, reason: null, canCancel: false })
    expect(chatGate(state)).toEqual({ enabled: true, reason: null, canCancel: false })
  })

  test("silent routine outcomes are hidden from visibleTurns and drop NO_REPLY text", () => {
    const notifyRun = view({ runId: "rt-notify", status: "completed", input: "", outcomeKind: "notify", resultText: "Morning digest ready." })
    const silentRun = view({ runId: "rt-silent", status: "completed", input: "", outcomeKind: "silent", resultText: "NO_REPLY" })
    const state = chatReducer(emptyChat, {
      type: "history",
      turns: [
        { input: "", origin: "routine", run: notifyRun },
        { input: "", origin: "routine", run: silentRun },
      ],
    })
    expect(visibleTurns(state).map(turn => turn.runId)).toEqual(["rt-notify"])
    expect(text(state.turns[1]!.answer)).toEqual([])

    // Live routine turn finishing silently disappears once end arrives.
    const live = chatReducer(emptyChat, {
      type: "history",
      turns: [{ input: "", origin: "routine", run: view({ runId: "rt-live", status: "running", input: "" }) }],
    })
    const streamed = chatReducer(live, { type: "event", runId: "rt-live", event: ev(1, { kind: "body.commit", outputId: "o", text: "NO_REPLY" }) })
    const ended = chatReducer(streamed, {
      type: "end",
      runId: "rt-live",
      run: view({ runId: "rt-live", status: "completed", input: "", outcomeKind: "silent", resultText: "NO_REPLY" }),
      error: null,
    })
    expect(visibleTurns(ended)).toEqual([])
  })
})
