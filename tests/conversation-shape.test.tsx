// The one shape of a turn in the desktop chat: prompt, progress prose as normal text, then the answer. While it works
// there is exactly one activity line; once there is an answer the process is one line above it; a turn without one stays
// open. The Qoder / A2A view is covered by qca-run-details and monologue; what pressing does, by conversation-shape-browser.
import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { Chat, type TurnActions } from "../src/renderer/components/Chat.tsx"
import { processFoldable, splitReply } from "../src/renderer/state/agent-groups.ts"
import { chatReducer, emptyChat, type ChatAction, type ChatState } from "../src/renderer/state/chat.ts"
import { builtinAgentIcon } from "../src/shared/agent-icons.ts"
import type { AgentCallView, AgentExchangeView, RunViewModel } from "../src/shared/model.ts"

const run = (extra: Partial<RunViewModel> = {}): RunViewModel => ({
  runId: "r", status: "running", revision: 1, title: "t", input: "Fix the build", question: null, resultText: null, approvals: [], cancellationRequested: false,
  conversation: "c", createdAt: 1_000, changes: [], ...extra,
})
const event = (readSeq: number, body: Record<string, unknown>): ChatAction => ({ type: "event", runId: "r", event: { readSeq, at: readSeq * 1_000 + 1_000, event: body } as never })
const prose = (readSeq: number, text: string) => event(readSeq, { kind: "body.commit", outputId: `p${readSeq}`, text, purpose: "progress" })
const started: ChatAction[] = [{ type: "sending", key: "k", input: "Fix the build" }, { type: "started", key: "k", run: run() }]
const done = (status = "completed", extra: Partial<RunViewModel> = {}): ChatAction[] => [
  event(8, { kind: "terminal", code: status }),
  { type: "end", runId: "r", run: run({ status, completedAt: 401_000, ...extra }), error: null },
]
const call = (state: string, extra: Partial<AgentCallView> = {}): AgentCallView => ({
  callId: `c-${state}`, agentName: "Beta", remote: false, state, detached: false, childRunId: null, createdAt: 2_500, updatedAt: 3_000, reason: null, request: "Look", result: null, question: null, ...extra,
})
const steps = (items: unknown[], agentCalls: AgentCallView[] = []): ChatAction[] => [
  { type: "activity_want", key: "k" },
  { type: "activity_page", runId: "r", target: "r", page: { items: items as never, agentCalls, nextAfter: 9, hasMore: false } },
  { type: "activity_done", runId: "r" },
]
const tool = (seq: number, name: string, phase: string, callId: string, input?: string) => ({ seq, at: seq * 1_000 + 1_500, kind: "tool", phase, name, callId, ...(input === undefined ? {} : { input }) })

const chat = (...actions: ChatAction[]): ChatState => actions.reduce(chatReducer, emptyChat)
const actions: TurnActions = { reply: async () => false, loadApprovals: () => undefined, decide: async () => ({ consoleOnly: false }), reload: () => undefined, openInFlybots: () => undefined }
const draw = (state: ChatState, exchanges: readonly AgentExchangeView[] = []): string =>
  renderToStaticMarkup(<Chat chat={state} exchanges={exchanges} agentName="Helper" agentIcon={builtinAgentIcon(undefined, "o/a")} status={null} busyKeys={new Set()} actions={actions} steps={{ onWant: () => undefined }} />)
const statuses = (html: string) => html.match(/role="status"/g)?.length ?? 0
const answered = [prose(1, "The lockfile is stale, so I am regenerating it."), prose(2, "Regenerated; running the build."), event(3, { kind: "body.commit", outputId: "a", text: "The build passes." })]

describe("while a turn works", () => {
  test("the prose is normal text in order, and one line (the only live region) says it is at work", () => {
    const html = draw(chat(...started, prose(1, "The lockfile is stale."), prose(2, "Regenerating it.")))
    expect(html.indexOf("The lockfile is stale.")).toBeLessThan(html.indexOf("Regenerating it."))
    expect(html).not.toMatch(/monologue|agent-note|Thinking/u)
    expect(statuses(html)).toBe(1)
    expect(html).toContain('<p class="phase" role="status">Working…</p>')
    // The steps are there on request, closed.
    expect(html).toMatch(/<button class="steps-head" aria-expanded="false">.*?Steps<\/button>/s)
  })

  test("waiting is said on that line only: before any prose it names the Agent, while the answer streams it says so", () => {
    expect(draw(chat(...started))).toContain('role="status">Waiting for Helper to reply…</p>')
    const writing = draw(chat(...started, event(1, { kind: "body.delta", outputId: "a", delta: "The bu" })))
    expect(writing).toContain('role="status">Writing the answer…</p>')
    expect(statuses(writing)).toBe(1)
  })

  test("reconnecting replaces the activity line rather than adding one", () => {
    const html = draw(chat(...started, prose(1, "Looking."), { type: "stream_reconnecting", runId: "r" }))
    expect(statuses(html)).toBe(1)
    expect(html).toContain("Reconnecting to live updates…")
  })

  test("a wait for an approval or an answer has no second activity line", () => {
    const html = draw(chat(...started, prose(1, "Ready to publish."), event(2, { kind: "status", code: "waiting_input" })))
    expect(html).toContain("The Agent is waiting for your answer.")
    expect(html).not.toContain("turn-live")
  })

  test("reasoning is never a row, even once the steps are read", () => {
    const html = draw(chat(...started, ...steps([{ seq: 1, at: 2_000, kind: "thinking", text: "SECRET-REASONING" }])))
    expect(html).not.toContain("SECRET-REASONING")
    expect(html).not.toContain("Thinking")
  })
})

describe("a turn that completed with an answer", () => {
  test("is one line above the answer: the duration and the updates, nothing that was not read", () => {
    const html = draw(chat(...started, ...answered, ...done()))
    expect(html).toContain('<button class="steps-head" aria-expanded="false">')
    expect(html).toContain('<span class="steps-summary">Worked for 6m 40s · 2 updates</span>')
    expect(html).not.toContain("The lockfile is stale")
    expect(html.indexOf("steps-summary")).toBeLessThan(html.indexOf("The build passes."))
    expect(html).not.toMatch(/turn-live|role="status"|Run details/u)
  })

  test("once the steps are read the line counts them and the outcome they establish", () => {
    const html = draw(chat(...started, ...answered, ...done(), ...steps([
      tool(1, "edit_file", "called", "e", '{"path":"bun.lock"}'), tool(2, "edit_file", "completed", "e"),
    ])))
    // The reader asked for them: open, with the prose in its place among the tools.
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain("Worked for 6m 40s · 2 steps · 1 file changed")
    expect(html.indexOf("The lockfile is stale")).toBeLessThan(html.indexOf("Edited a file"))
  })

  test("a short turn with nothing on the way offers its details and nothing else", () => {
    const html = draw(chat(...started, event(1, { kind: "body.commit", outputId: "a", text: "Hi." }), ...done("completed", { completedAt: 1_100 })))
    expect(html).toContain('<span class="steps-summary">Run details</span>')
    expect(html).not.toContain("steps-list")
  })

  test("a message to another Agent stays in view beside the folded process", () => {
    const exchange: AgentExchangeView = { id: "x", direction: "outgoing", peerName: "Beta", peerRef: "o/b", count: 1, firstAt: 2_500, lastAt: 2_500, state: "failed" }
    const html = draw(chat(...started, ...answered, ...done()), [exchange])
    expect(html).toContain("这次往来未完成")
    expect(html.indexOf("这次往来未完成")).toBeLessThan(html.indexOf("The build passes."))
  })
})

describe("what stays open", () => {
  for (const status of ["failed", "cancelled"]) {
    test(`a ${status} turn keeps its prose readable`, () => {
      const html = draw(chat(...started, prose(1, "Halfway through."), ...done(status)))
      expect(html).toContain("Halfway through.")
      expect(html).not.toContain("turn-live")
    })
  }

  test("a completed turn without an answer, or one that needs a decision or did not get there, is not folded", () => {
    const unanswered = draw(chat(...started, prose(1, "Halfway through."), ...done()))
    expect(unanswered).toContain("Halfway through.")
    for (const outcomeKind of ["needs_decision", "failed", "uncertain"] as const) {
      expect(draw(chat(...started, ...answered, ...done("completed", { outcomeKind })))).toContain("The lockfile is stale")
    }
    expect(processFoldable({ status: "completed", run: run({ outcomeKind: "notify" }) }, true)).toBe(true)
    expect(processFoldable({ status: "completed", run: null }, false)).toBe(false)
    expect(processFoldable({ status: "completed", run: null, superseded: true }, true)).toBe(false)
  })

  test("calls to other Agents that need someone and failures nothing made good are shown outside the fold", () => {
    const failing = [tool(1, "run_command", "called", "u", '{"command":"upload"}'), tool(2, "run_command", "failed", "u")]
    // Read, then closed by the reader: a fresh turn that was never opened looks the same, so draw one with `opened` off.
    const state = chat(...started, ...answered, ...done(), ...steps(failing, [call("input_required", { question: "Which day?" }), call("completed", { result: "done it" })]))
    const closed: ChatState = { ...state, turns: state.turns.map((turn) => ({ ...turn, activity: { ...turn.activity, opened: false } })) }
    const html = draw(closed)
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain("upload")
    expect(html).toContain("Which day?")
    expect(html).not.toContain("done it")
    expect(html).not.toContain("The lockfile is stale")
    expect(html).toContain("1 failed")
  })
})

test("a reply is its prose and its answers; prose without a time keeps its place after the one before it", () => {
  const block = (kind: "progress" | "answer", key: string, at?: number) => ({ kind, key, text: key, streaming: false, ...(at === undefined ? {} : { at }) })
  expect(splitReply([block("progress", "a", 5), block("progress", "b"), block("answer", "c")], 1)).toEqual({
    notes: [{ key: "a", at: 5, text: "a" }, { key: "b", at: 5, text: "b" }], answers: [block("answer", "c")],
  })
})
