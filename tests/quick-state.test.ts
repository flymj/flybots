import { describe, expect, test } from "bun:test"
import { botOfConversation, quickReducer, initialQuick, defaultSelection, optionKey, selectedOption, currentConversationId, currentChat, quickGate, startRequest, toPrefs, quickBlocked, hasRunningTurn, type QuickAction, type QuickOption, type QuickState } from "../src/renderer/state/quick.ts"
import type { AgentView, IpcError, RunViewModel } from "../src/shared/model.ts"

const agent = (over: Partial<AgentView> = {}): AgentView => ({ ref: "o/a", ownerAccountId: "o", agentId: "a", name: "Assistant", enabled: true, owned: true, callable: true, ...over })
const opt = (botId: string, kind: "voxloom" | "a2a", over: Partial<AgentView> = {}): QuickOption => { const a = agent(over); return { key: optionKey(botId, a.ref), botId, botName: botId, kind, agent: a } }
const run = (over: Partial<RunViewModel> = {}): RunViewModel => ({ runId: "r1", status: "running", revision: 1, title: "", input: "", question: null, resultText: null, approvals: [], cancellationRequested: false, conversation: null, createdAt: 1, changes: [], ...over })
const apply = (state: QuickState, ...actions: QuickAction[]): QuickState => actions.reduce(quickReducer, state)
const loaded = (options: QuickOption[], remembered: { botId: string; agentRef: string } | null = null, conversations: Record<string, string> = {}): QuickState =>
  apply(initialQuick, { type: "options", options, error: null }, { type: "prefs", prefs: { selection: remembered, conversations } })

describe("quick-ask state", () => {
  test("first run selects the local VoxLoom's first callable Agent; a remembered choice wins once it exists", () => {
    const options = [opt("a2a-1", "a2a", { ref: "p/x", agentId: "x" }), opt("voxloom", "voxloom", { ref: "o/nope", callable: false }), opt("voxloom", "voxloom", { ref: "o/b", agentId: "b" }), opt("voxloom", "voxloom")]
    expect(defaultSelection(options, null)).toBe(optionKey("voxloom", "o/b"))
    expect(defaultSelection(options, optionKey("a2a-1", "p/x"))).toBe(optionKey("a2a-1", "p/x"))
    expect(defaultSelection(options, optionKey("gone", "z"))).toBe(optionKey("voxloom", "o/b"))
    expect(defaultSelection([opt("a2a-1", "a2a")], null)).toBe(optionKey("a2a-1", "o/a"))
    expect(defaultSelection([], null)).toBeNull()
  })

  test("prefs arriving before or after the options give the same selection", () => {
    const options = [opt("voxloom", "voxloom"), opt("a2a-1", "a2a", { ref: "p/x" })]
    const remembered = { botId: "a2a-1", agentRef: "p/x" }
    const a = apply(initialQuick, { type: "prefs", prefs: { selection: remembered, conversations: {} } }, { type: "options", options, error: null })
    const b = apply(initialQuick, { type: "options", options, error: null }, { type: "prefs", prefs: { selection: remembered, conversations: {} } })
    expect(a.selectedKey).toBe(optionKey("a2a-1", "p/x"))
    expect(b.selectedKey).toBe(a.selectedKey)
  })

  test("the clipboard toggle is off by default, flips, shows only a count, and is never saved", () => {
    let s = loaded([opt("voxloom", "voxloom")])
    expect(s.clipboard).toEqual({ on: false, chars: null })
    s = apply(s, { type: "toggle_clipboard" }, { type: "clipboard_chars", chars: 1234 })
    expect(s.clipboard).toEqual({ on: true, chars: 1234 })
    expect(JSON.stringify(toPrefs(s))).not.toContain("clipboard")
    s = apply(s, { type: "toggle_clipboard" })
    expect(s.clipboard).toEqual({ on: false, chars: null })
    // a count that arrives after it was switched off is ignored
    expect(apply(s, { type: "clipboard_chars", chars: 9 }).clipboard.on).toBe(false)
  })

  test("a send goes to the selected Agent's long-term conversation, the same one the chat window shows", () => {
    let s = loaded([opt("voxloom", "voxloom")])
    const first = startRequest(s, "  hello  ")!
    expect(first).toEqual({ botId: "voxloom", agent: { ownerAccountId: "o", agentId: "a" }, input: "hello", conversation: "agent.a" })
    expect(currentConversationId(s)).toBe("agent.a")
    s = apply(s, { type: "chat", conversationId: "agent.a", action: { type: "sending", key: "k1", input: "hello" } }, { type: "chat", conversationId: "agent.a", action: { type: "started", key: "k1", run: run() } })
    // a run is in progress: no second send
    expect(startRequest(s, "again")).toBeNull()
    expect(hasRunningTurn(s)).toBe(true)
    s = apply(s, { type: "chat", conversationId: "agent.a", action: { type: "end", runId: "r1", run: run({ status: "completed", resultText: "hi" }), error: null } })
    expect(startRequest(s, "again")!.conversation).toBe("agent.a")
  })

  test("empty input, no selection and a busy conversation produce no request", () => {
    const s = loaded([opt("voxloom", "voxloom")])
    expect(startRequest(s, "   ")).toBeNull()
    expect(startRequest(initialQuick, "hi")).toBeNull()
  })

  test("a run in the Agent's conversation is followed through the bot that Agent belongs to", () => {
    const s = loaded([opt("voxloom", "voxloom"), opt("a2a-1", "a2a", { ref: "p/x", agentId: "x" })])
    expect(botOfConversation(s, "agent.a")).toBe("voxloom")
    const peer = apply(s, { type: "select", key: optionKey("a2a-1", "p/x") })
    expect(botOfConversation(peer, currentConversationId(peer)!)).toBe("a2a-1")
    expect(botOfConversation(s, "qa-unknown")).toBeNull()
  })

  test("a conversation id remembered by an older version is not used: the Agent's own conversation is", () => {
    const s = loaded([opt("voxloom", "voxloom")], null, { [optionKey("voxloom", "o/a")]: "qa-old" })
    expect(currentConversationId(s)).toBe("agent.a")
    expect(startRequest(s, "hi")!.conversation).toBe("agent.a")
  })

  test("one conversation per bot/Agent: switching selection switches conversation and back again finds it", () => {
    let s = loaded([opt("voxloom", "voxloom"), opt("a2a-1", "a2a", { ref: "p/x", agentId: "x" })])
    expect(currentConversationId(s)).toBe("agent.a")
    s = apply(s, { type: "select", key: optionKey("a2a-1", "p/x") })
    expect(currentConversationId(s)).toMatch(/^agent\.x\.[0-9a-f]{8}$/u)
    expect(toPrefs(s).selection).toEqual({ botId: "a2a-1", agentRef: "p/x" })
    s = apply(s, { type: "select", key: "nonexistent|key" })
    expect(selectedOption(s)?.botId).toBe("a2a-1")
    s = apply(s, { type: "select", key: optionKey("voxloom", "o/a") })
    expect(currentConversationId(s)).toBe("agent.a")
  })

  test("clipboard on: the request asks the main process to attach it; the page never sends text", () => {
    let s = loaded([opt("voxloom", "voxloom")])
    s = apply(s, { type: "toggle_clipboard" })
    const request = startRequest(s, "explain this")!
    expect(request.attachClipboard).toBe(true)
    expect(Object.keys(request).sort()).toEqual(["agent", "attachClipboard", "botId", "conversation", "input"])
  })

  test("over-limit refusal: the send fails with the message, the question text is not lost from the state and the toggle stays on until the user decides", () => {
    let s = loaded([opt("voxloom", "voxloom")])
    s = apply(s, { type: "toggle_clipboard" }, { type: "clipboard_chars", chars: 40_000 }, { type: "chat", conversationId: "agent.a", action: { type: "sending", key: "k", input: "explain" } })
    const error: IpcError = { code: "payload_too_large", message: "The clipboard holds 40,000 characters; at most 32,000 can be attached." }
    s = apply(s, { type: "chat", conversationId: "agent.a", action: { type: "send_failed", key: "k", error } })
    expect(currentChat(s).notice).toEqual(error)
    expect(currentChat(s).turns).toHaveLength(0)
    expect(s.clipboard).toEqual({ on: true, chars: 40_000 })
    expect(quickGate(s).enabled).toBe(true)
    // once a send is accepted the toggle is consumed
    expect(apply(s, { type: "clipboard_consumed" }).clipboard.on).toBe(false)
  })

  test("hidden while running: showing the window again keeps the run and chat, drops only the clipboard toggle", () => {
    let s = loaded([opt("voxloom", "voxloom")])
    s = apply(s, { type: "toggle_clipboard" }, { type: "chat", conversationId: "agent.a", action: { type: "sending", key: "k", input: "q" } }, { type: "chat", conversationId: "agent.a", action: { type: "started", key: "k", run: run() } },
      { type: "chat", conversationId: "agent.a", action: { type: "event", runId: "r1", event: { readSeq: 1, at: 1, event: { kind: "body.delta", outputId: "o", delta: "partial" } } } })
    const shown = apply(s, { type: "shown" })
    expect(shown.clipboard).toEqual({ on: false, chars: null })
    expect(shown.chats).toBe(s.chats)
    expect(hasRunningTurn(shown)).toBe(true)
    expect(shown.selectedKey).toBe(s.selectedKey)
    // events that arrive while hidden still land in the chat
    const later = apply(shown, { type: "chat", conversationId: "agent.a", action: { type: "end", runId: "r1", run: run({ status: "completed", resultText: "done" }), error: null } })
    expect(hasRunningTurn(later)).toBe(false)
  })

  test("a question in quick ask is answerable in place (waiting_input keeps the gate closed for new input)", () => {
    let s = loaded([opt("voxloom", "voxloom")])
    s = apply(s, { type: "chat", conversationId: "agent.a", action: { type: "sending", key: "k", input: "q" } }, { type: "chat", conversationId: "agent.a", action: { type: "started", key: "k", run: run({ status: "waiting_for_input", question: "Which project?" }) } })
    expect(currentChat(s).turns[0]!.question).toEqual({ text: "Which project?", choices: [] })
    expect(quickGate(s).enabled).toBe(false)
  })

  test("saved prefs hold the selection and the conversation ids; a selection whose bot is not reachable yet is kept, not erased", () => {
    const s = apply(initialQuick, { type: "prefs", prefs: { selection: { botId: "voxloom", agentRef: "o/a" }, conversations: { "voxloom|o/a": "qa-1" } } })
    // VoxLoom is not ready yet: no options, but nothing remembered is lost
    expect(toPrefs(s)).toEqual({ selection: { botId: "voxloom", agentRef: "o/a" }, conversations: { "voxloom|o/a": "qa-1" } })
    const later = apply(s, { type: "options", options: [opt("voxloom", "voxloom")], error: null })
    expect(toPrefs(later).selection).toEqual({ botId: "voxloom", agentRef: "o/a" })
  })

  test("the empty state gives the status line's reason when nothing can be asked", () => {
    expect(quickBlocked(initialQuick, "VoxLoom is not installed.")).toBe("VoxLoom is not installed.")
    expect(quickBlocked({ ...initialQuick, optionsError: "no model" }, "x")).toBe("no model")
    expect(quickBlocked(loaded([opt("voxloom", "voxloom")]), "x")).toBeNull()
  })
})

test("a Quick Ask clipboard attachment never follows a recipient switch, including an automatic fallback", () => {
  const alice = opt("voxloom", "voxloom")
  const bob = opt("a2a-1", "a2a", { ref: "p/x", agentId: "x" })
  const initial = apply(loaded([alice, bob]), { type: "toggle_clipboard" }, { type: "clipboard_chars", chars: 231 })
  const fallback = apply(initial, { type: "options", options: [bob], error: null })
  const switched = apply(initial, { type: "select", key: bob.key })
  for (const state of [fallback, switched]) {
    expect(state.selectedKey).toBe(bob.key)
    expect(state.clipboard).toEqual({ on: false, chars: null })
    expect(startRequest(state, "hi")).not.toHaveProperty("attachClipboard")
    const attached = apply(state, { type: "toggle_clipboard" })
    expect(apply(attached, { type: "clipboard_consumed", key: alice.key })).toBe(attached)
    expect(apply(attached, { type: "clipboard_consumed", key: bob.key }).clipboard.on).toBe(false)
  }
  expect(apply(initial, { type: "options", options: [alice, bob], error: null }).clipboard).toBe(initial.clipboard)
})
