// Another Agent answers in its own voice (engine `peerReplies`, SDK 1.4.28): the projection, the chat state (history and the live `peer.reply` event), what is drawn and the run details note.
import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { Chat, type PeerLookup, type TurnActions } from "../src/renderer/components/Chat.tsx"
import { Steps, ANSWER_SHOWN_TEXT } from "../src/renderer/components/Steps.tsx"
import { applyActivityPage, noActivity } from "../src/renderer/state/activity.ts"
import { chatReducer, emptyChat, isSilentTurn, visibleTurns, type ChatState } from "../src/renderer/state/chat.ts"
import { withoutSilentToken } from "../src/renderer/state/chat-timeline.ts"
import { toRunView, toTurnView } from "../src/main/project.ts"
import { builtinAgentIcon } from "../src/shared/agent-icons.ts"
import { mergePeerReplies, toPeerReplyView } from "../src/shared/peer-reply.ts"
import { supportsPeerReplies } from "../vendor/voxloom-agent-client/src/index.ts"
import type { ConversationTurn, RunView } from "../vendor/voxloom-agent-client/src/index.ts"

const reply = (extra: Record<string, unknown> = {}) => ({ callId: "call-1", agent: { ownerAccountId: "owner", agentId: "beta", name: "Beta" }, remote: false, text: "BETA answers in full.\n\nSecond paragraph.", at: 150, ...extra })
const sdkRun = (extra: Record<string, unknown> = {}): RunView => ({
  taskId: "run-1", status: "completed", revision: 3, title: "t", input: "ask beta", agent: { ref: "o/a", ownerAccountId: "o", agentId: "alpha", revision: 1 }, createdAt: 100, revokedAt: null, question: null,
  result: null, attention: null, attentionSource: null, team: null, collaboration: null, approvals: [], selfApprovals: [], mcpApprovals: [], cancellationRequested: false, conversation: "c1",
  outcomeKind: "silent", peerReplies: [reply()], ...extra,
}) as unknown as RunView
const turnOf = (extra: Record<string, unknown> = {}, input = "ask beta") => toTurnView({ input, run: sdkRun(extra) } as unknown as ConversationTurn)
const loaded = (turns: ReturnType<typeof toTurnView>[]): ChatState => chatReducer(emptyChat, { type: "history", turns })
const event = (readSeq: number, payload: Record<string, unknown>) => ({ readSeq, at: 150, event: payload }) as never

describe("projection", () => {
  test("a reply is bounded and carries only the Agent pair the page already holds; a malformed one is dropped", () => {
    const view = toRunView(sdkRun({ peerReplies: [reply({ text: "x".repeat(70_000), extra: "no", agent: { ownerAccountId: "owner", agentId: "beta", name: "Be\u0007ta", childRunId: "secret-run" } }), reply({ callId: "" }), { nope: true }, reply({ callId: "call-2", text: "  " })] }))
    expect(view.peerReplies).toHaveLength(1)
    expect(view.peerReplies![0]).toEqual({ callId: "call-1", agent: { ownerAccountId: "owner", agentId: "beta" }, name: "Be ta", remote: false, text: "x".repeat(64_000), at: 150 })
    expect(JSON.stringify(view)).not.toContain("secret-run")
    expect(toRunView(sdkRun({ peerReplies: undefined })).peerReplies).toBeUndefined()
    expect(toRunView(sdkRun({ peerReplies: [] })).peerReplies).toBeUndefined()
  })

  test("a server without the capability is unaffected, and the capability reads from meta", () => {
    expect(supportsPeerReplies({ capabilities: { peerReplies: true } } as never)).toBe(true)
    expect(supportsPeerReplies({ capabilities: {} } as never)).toBe(false)
  })

  test("merging keeps publication order and never shows a call twice", () => {
    const a = toPeerReplyView(reply({ callId: "a", at: 10 }))!, b = toPeerReplyView(reply({ callId: "b", at: 20 }))!
    expect(mergePeerReplies([b], [a, b])!.map((item) => item.callId)).toEqual(["a", "b"])
    expect(mergePeerReplies([a], [a])).toEqual([a])
    expect(mergePeerReplies(undefined, undefined)).toBeUndefined()
  })
})

describe("chat state", () => {
  test("history: a finished turn that only showed a reply is kept (not hidden as silent) and has no answer of its own", () => {
    const state = loaded([turnOf()])
    const turn = state.turns[0]!
    expect(turn.run?.outcomeKind).toBe("silent")
    expect(turn.peerReplies).toHaveLength(1)
    expect(turn.answer.blocks).toEqual([])
    expect(isSilentTurn(turn)).toBe(false)
    expect(visibleTurns(state)).toHaveLength(1)
    // The same outcome without a reply is still a hidden proactive run.
    expect(visibleTurns(loaded([turnOf({ peerReplies: undefined })]))).toHaveLength(0)
  })

  test("live: the event adds the reply at once, a replay or the final view does not add it twice, and a later view keeps it", () => {
    let state = loaded([turnOf({ status: "running", peerReplies: undefined, outcomeKind: undefined })])
    state = chatReducer(state, { type: "event", runId: "run-1", event: event(1, { kind: "peer.reply", ...reply() }) })
    expect(state.turns[0]!.peerReplies?.map((item) => item.callId)).toEqual(["call-1"])
    expect(state.turns[0]!.status).toBe("running")
    state = chatReducer(state, { type: "event", runId: "run-1", event: event(1, { kind: "peer.reply", ...reply() }) })
    state = chatReducer(state, { type: "event", runId: "run-1", event: event(2, { kind: "peer.reply", ...reply() }) })
    expect(state.turns[0]!.peerReplies).toHaveLength(1)
    state = chatReducer(state, { type: "event", runId: "run-1", event: event(3, { kind: "peer.reply", ...reply({ callId: "call-2", agent: { ownerAccountId: "owner", agentId: "gamma", name: "Gamma" }, text: "second", at: 160 }) }) })
    state = chatReducer(state, { type: "event", runId: "run-1", event: event(4, { kind: "terminal", code: "completed" }) })
    state = chatReducer(state, { type: "end", runId: "run-1", run: toRunView(sdkRun({ peerReplies: [reply(), reply({ callId: "call-2", text: "second", at: 160, agent: { ownerAccountId: "owner", agentId: "gamma", name: "Gamma" } })] })), error: null })
    expect(state.turns[0]!.peerReplies?.map((item) => item.callId)).toEqual(["call-1", "call-2"])
    expect(state.turns[0]!.status).toBe("completed")
    expect(visibleTurns(state)).toHaveLength(1)
    const again = chatReducer(state, { type: "history", turns: [turnOf()] })
    expect(again.turns[0]!.peerReplies?.map((item) => item.callId)).toEqual(["call-1", "call-2"])
  })

  test("a malformed event is ignored", () => {
    const state = chatReducer(loaded([turnOf({ status: "running", peerReplies: undefined })]), { type: "event", runId: "run-1", event: event(1, { kind: "peer.reply", text: "no agent" }) })
    expect(state.turns[0]!.peerReplies).toBeUndefined()
  })
})

const actions: TurnActions = { reply: async () => false, loadApprovals: () => undefined, decide: async () => ({ consoleOnly: false }), reload: () => undefined, openInFlybots: () => undefined }
const draw = (chat: ChatState, peers?: PeerLookup): string => renderToStaticMarkup(<Chat chat={chat} agentName="Alpha" agentIcon={builtinAgentIcon(undefined, "o/alpha")} status={null} busyKeys={new Set()} actions={actions} {...(peers === undefined ? {} : { peers })} />)

describe("drawing", () => {
  test("the other Agent's message has its own name and avatar, the full text, and nothing else: no empty bubble, no placeholder", () => {
    const html = draw(loaded([turnOf()]))
    expect(html).toContain("BETA answers in full.")
    expect(html).toContain("Second paragraph.")
    expect(html).toContain('aria-label="Beta"')
    expect(html).toContain('data-peer-call="call-1"')
    expect(html).toContain('class="group-author"')
    expect(html.match(/class="bubble agent/g)).toHaveLength(1)
    expect(html).not.toContain('aria-label="Alpha"')
    expect(html).not.toMatch(/no reply|nothing to add/i)
    expect(html).toContain("ask beta")
  })

  test("the origin chip follows the Agent: Qoder for a Qoder Cloud Agent, A2A for another imported one, none for a local Agent", () => {
    const qoder: PeerLookup = () => ({ icon: "spark" as never, qoder: true })
    expect(draw(loaded([turnOf({ peerReplies: [reply({ remote: true })] })]), qoder)).toContain("qoder-chip")
    const a2a = draw(loaded([turnOf({ peerReplies: [reply({ remote: true })] })]))
    expect(a2a).toContain("a2a-chip")
    expect(a2a).not.toContain("qoder-chip")
    const local = draw(loaded([turnOf()]))
    expect(local).not.toContain("a2a-chip")
    expect(local).not.toContain("qoder-chip")
  })

  test("several replies keep publication order, and come before the asked Agent's own text when it wrote some", () => {
    const html = draw(loaded([turnOf({ outcomeKind: "notify", result: { text: "ALPHA adds a remark.", completedAt: 200 }, peerReplies: [reply({ callId: "c1", text: "FIRST-VOICE", at: 120 }), reply({ callId: "c2", text: "SECOND-VOICE", at: 130, agent: { ownerAccountId: "owner", agentId: "gamma", name: "Gamma" } })] })]))
    expect(html.indexOf("FIRST-VOICE")).toBeLessThan(html.indexOf("SECOND-VOICE"))
    expect(html.indexOf("SECOND-VOICE")).toBeLessThan(html.indexOf("ALPHA adds a remark."))
    expect(html).toContain('aria-label="Alpha"')
  })

  test("while the run is still working a live reply is drawn at once, followed by the Agent's own phase line", () => {
    let state = loaded([turnOf({ status: "running", peerReplies: undefined, outcomeKind: undefined })])
    state = chatReducer(state, { type: "event", runId: "run-1", event: event(1, { kind: "peer.reply", ...reply() }) })
    const html = draw(state)
    expect(html).toContain("BETA answers in full.")
    expect(html).toContain("Waiting for Alpha to reply")
  })

  test("a bare NO_REPLY streaming from the asked Agent is not drawn once replies exist, but is for any other turn", () => {
    const blocks = [{ kind: "answer", text: " NO_REPLY ", streaming: true, key: "k" }, { kind: "answer", text: "More", streaming: false, key: "m" }]
    expect(withoutSilentToken(blocks, true).map((block) => block.key)).toEqual(["m"])
    expect(withoutSilentToken(blocks, false)).toHaveLength(2)
    let state = loaded([turnOf({ status: "running", peerReplies: undefined, outcomeKind: undefined })])
    state = chatReducer(state, { type: "event", runId: "run-1", event: event(1, { kind: "peer.reply", ...reply() }) })
    state = chatReducer(state, { type: "event", runId: "run-1", event: event(2, { kind: "body.delta", outputId: "o1", delta: "NO_REPLY" }) })
    expect(draw(state)).not.toContain("NO_REPLY")
  })
})

describe("run details", () => {
  const call = { callId: "call-1", agentName: "Beta", remote: false, state: "completed", detached: false, childRunId: null, createdAt: 110, updatedAt: 140, reason: null, request: "Please answer the question", result: "BETA answers (excerpt)", question: null }
  const withActivity = (replies: boolean) => {
    let state = loaded([turnOf(replies ? {} : { peerReplies: undefined, outcomeKind: "notify", result: { text: "Alpha says", completedAt: 200 } })])
    state = chatReducer(state, { type: "activity_want", key: state.turns[0]!.key })
    state = chatReducer(state, { type: "activity_page", runId: "run-1", target: "run-1", page: { items: [], agentCalls: [call as never], nextAfter: 1, hasMore: false } })
    return state.turns[0]!
  }

  test("the request quote stays; a call whose answer was shown says so instead of quoting it again", () => {
    const html = renderToStaticMarkup(<Steps turn={withActivity(true)} notes={[]} onWant={() => undefined} />)
    expect(html).toContain("Please answer the question")
    expect(html).toContain(ANSWER_SHOWN_TEXT)
    expect(html).not.toContain("BETA answers (excerpt)")
  })

  test("a private call (nothing was shown) still quotes the answer excerpt", () => {
    const html = renderToStaticMarkup(<Steps turn={withActivity(false)} notes={[]} onWant={() => undefined} />)
    expect(html).toContain("BETA answers (excerpt)")
    expect(html).not.toContain(ANSWER_SHOWN_TEXT)
  })

  test("activity state is untouched by the reply", () => {
    expect(applyActivityPage(noActivity, "r", { items: [], agentCalls: [], nextAfter: 0, hasMore: false }).runs.r).toBeDefined()
  })
})
