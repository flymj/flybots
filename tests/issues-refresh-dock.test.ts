// What makes the lists read again (the Agent list after a change made by conversation, the model lists after a change of the
// catalog), and what the dock above the composer shows in place of cards in the history.
import { describe, expect, test } from "bun:test"
import { bareToolName, toChangeView } from "../src/main/project.ts"
import { effortNote, effortOptionsWithoutLevels, NO_LEVELS_NOTE, NO_OFF_NOTE, showsEffortControl } from "../src/renderer/state/agent-effort.ts"
import { chatReducer, emptyChat } from "../src/renderer/state/chat.ts"
import { changesReducer, initialChanges, onlyChanges, pendingAsks } from "../src/renderer/state/changes.ts"
import { agentHosts, newAgentReducer } from "../src/renderer/state/new-agent.ts"
import { newAgentListChanges } from "../src/renderer/state/onboarding.ts"
import type { AgentView, BotView, ChangeView, RunViewModel } from "../src/shared/model.ts"
import type { ChangeInfo } from "../vendor/voxloom-agent-client/src/index.ts"

const info = (tool: string, over: Record<string, unknown> = {}): ChangeInfo => ({ changeId: "c1", tool, origin: "model", tier: "confirm", state: "applied", digest: "d", summary: "s", items: [], fields: [], createdAt: 1, expiresAt: 2, undoable: false, undoneAt: null, outcome: null, ...over }) as unknown as ChangeInfo

describe("which Changes make a list stale", () => {
  test("the door a Change came through never hides what it changes", () => {
    expect(bareToolName("voxloom_admin.update_agent")).toBe("update_agent")
    expect(bareToolName("voxloom_operator.add_model_provider")).toBe("add_model_provider")
    expect(bareToolName("agent_self.propose_create_agent")).toBe("create_agent")
    expect(bareToolName("agent_self.propose_delete_agent")).toBe("delete_agent")
    expect(bareToolName("update_config")).toBe("update_config")
    expect(bareToolName(7)).toBeNull()
  })
  test("an Agent created or deleted by an Agent's own proposal changes the Agent list", () => {
    // Chat cannot write these directly: the proposal is the only way a conversation adds or removes an Agent.
    for (const tool of ["agent_self.propose_create_agent", "agent_self.propose_delete_agent", "voxloom_admin.create_agent", "update_config"]) expect(toChangeView(info(tool)).affects).toBe("agents")
  })
  test("a change of the model catalog is `models`, whichever door proposed it", () => {
    for (const tool of ["add_model_provider", "voxloom_operator.add_model_provider", "voxloom_operator.remove_model_provider", "update_model_provider", "set_default_model", "use_discovered_local_model", "connect_t_one", "rotate_model_provider_key"]) expect(toChangeView(info(tool)).affects).toBe("models")
    expect(toChangeView(info("remember")).affects).toBeNull()
  })
  test("an applied `models` Change is reported once, and again when undone", () => {
    const change = toChangeView(info("voxloom_operator.add_model_provider"))
    const entries = { c1: { change, busy: null, notice: null } }
    const seen = new Set<string>()
    const fresh = newAgentListChanges(entries, seen)
    expect(fresh).toEqual(["c1"])
    for (const key of fresh) seen.add(key)
    expect(newAgentListChanges(entries, seen)).toEqual([])
    expect(newAgentListChanges({ c1: { change: { ...change, undoneAt: 9 }, busy: null, notice: null } }, seen)).toEqual(["c1:undo:9"])
  })
})

describe("the dock above the composer", () => {
  const change = (over: Partial<ChangeView>): ChangeView => ({ changeId: "c1", affects: null, origin: "model", summary: "Rename the Agent", items: [], fields: [], tier: "confirm", state: "pending", digest: "d", createdAt: 1, expiresAt: 10_000, undoable: false, undoneAt: null, outcome: null, ...over })
  const run = (over: Partial<RunViewModel>): RunViewModel => ({ runId: "r1", status: "completed", revision: 1, title: "", input: "hi", question: null, resultText: "ok", approvals: [], cancellationRequested: false, conversation: "c", createdAt: 1, changes: [], ...over })
  const chatWith = (view: RunViewModel) => chatReducer(emptyChat, { type: "history", turns: [{ input: "hi", run: view }] })

  test("nothing waits: the dock is empty", () => {
    expect(pendingAsks(emptyChat, initialChanges, 5)).toEqual([])
    expect(pendingAsks(chatWith(run({ changes: [change({ state: "applied" })] })), initialChanges, 5)).toEqual([])
  })
  test("a run paused on an approval and a Change that asks to be confirmed are both there, oldest first", () => {
    const chat = chatWith(run({ status: "waiting_for_approval", changes: [change({}), change({ changeId: "c2", fields: [{ name: "apiKey", label: "API key", secret: true }] }), change({ changeId: "c3", state: "rejected" })] }))
    const asks = pendingAsks(chat, initialChanges, 5)
    expect(asks.map((ask) => ask.kind === "approval" ? "approval" : ask.entry.change.changeId)).toEqual(["approval", "c1", "c2"])
  })
  test("pending Changes wait until a running turn finishes or pauses, and until its reply text has arrived", () => {
    const c = change({ changeId: "c-mcp", summary: "Add MCP server", fields: [{ name: "header:PRIVATE-TOKEN", label: "PRIVATE-TOKEN", secret: true }] })
    // Live turn: running with a Change returned by tool_batch_done -> held until the Agent finishes speaking.
    let live = chatReducer(chatReducer(emptyChat, { type: "sending", key: "k", input: "configure coop" }), { type: "started", key: "k", run: run({ status: "running", resultText: null, changes: [c] }) })
    expect(pendingAsks(live, initialChanges, 5)).toEqual([])
    // Early getRun sees completed + resultText before the stream closes or delivers the answer -> still held.
    live = chatReducer(live, { type: "run", run: run({ status: "completed", resultText: "Only paste the 20-char token.", changes: [c] }) })
    expect(pendingAsks(live, initialChanges, 5)).toEqual([])
    // Once the stream ends (committing the reply), the Change enters the dock.
    const ended = chatReducer(live, { type: "end", runId: "r1", run: run({ status: "completed", resultText: "Only paste the 20-char token.", changes: [c] }), error: null })
    expect(pendingAsks(ended, initialChanges, 5).map((ask) => ask.kind === "change" ? ask.entry.change.changeId : "approval")).toEqual(["c-mcp"])
    // Or if the stream already committed the answer before `terminal`, it shows right away.
    let streamed = chatReducer(chatReducer(emptyChat, { type: "sending", key: "k2", input: "configure coop" }), { type: "started", key: "k2", run: run({ status: "running", resultText: null, changes: [c] }) })
    streamed = chatReducer(streamed, { type: "event", runId: "r1", event: { readSeq: 1, at: 2, event: { kind: "body.commit", outputId: "o1", text: "Only paste the 20-char token." } } })
    expect(pendingAsks(streamed, initialChanges, 5)).toEqual([])
    streamed = chatReducer(streamed, { type: "event", runId: "r1", event: { readSeq: 2, at: 3, event: { kind: "terminal", code: "completed" } } })
    expect(pendingAsks(streamed, initialChanges, 5).map((ask) => ask.kind === "change" ? ask.entry.change.changeId : "approval")).toEqual(["c-mcp"])
    // A paused waiting_for_input turn also surfaces its Change.
    expect(pendingAsks(chatWith(run({ status: "waiting_for_input", question: "Ready?", changes: [c] })), initialChanges, 5).map((ask) => ask.kind === "change" ? ask.entry.change.changeId : "approval")).toEqual(["c-mcp"])
  })
  test("the store's latest word wins: a Change decided elsewhere, or past its expiry, leaves the dock", () => {
    const chat = chatWith(run({ changes: [change({})] }))
    const decided = changesReducer(initialChanges, { type: "seen", changes: [change({ state: "applied" })] })
    expect(pendingAsks(chat, decided, 5)).toEqual([])
    expect(pendingAsks(chat, initialChanges, 10_000)).toEqual([])
    // A window without Changes (an A2A bot) still docks its approvals and nothing else.
    expect(pendingAsks(chatWith(run({ status: "waiting_for_approval", changes: [change({})] })), null, 5).map((ask) => ask.kind)).toEqual(["approval"])
  })

  test("a run that waits for a Change asks once: the Change's card, not a second one for the same approval", () => {
    const [approval] = pendingAsks(chatWith(run({ status: "waiting_for_approval", changes: [change({})] })), initialChanges, 5)
    expect(approval?.kind === "approval" && [...approval.asChanges]).toEqual(["c1"])
    expect(onlyChanges([{ approvalId: "c1" }], new Set(["c1"]))).toBe(true)
    // Another approval of the run, or none read yet, keeps its card.
    expect(onlyChanges([{ approvalId: "c1" }, { approvalId: "mcp" }], new Set(["c1"]))).toBe(false)
    expect(onlyChanges([], new Set(["c1"]))).toBe(false)
  })
})

describe("thinking: the control is never silently absent", () => {
  const bot = { id: "voxloom", kind: "voxloom", name: "V", capabilities: { models: true, changes: true, changeFields: true }, removable: false, hasKey: false } as unknown as BotView
  const agent = { ref: "o/a", ownerAccountId: "o", agentId: "a", name: "A", enabled: true, owned: true, kind: "local", callable: true, model: { kind: "default" }, thinkingEffort: null } as AgentView
  test("an owned Agent on an engine that reports the effort gets the control, with or without a reasoning profile", () => {
    expect(showsEffortControl(bot, agent, [{ id: "m", label: "M", isDefault: true }])).toBe(true)
    expect(showsEffortControl(bot, agent, null)).toBe(false)
    expect(showsEffortControl(bot, { ...agent, thinkingEffort: undefined } as unknown as AgentView, [])).toBe(false)
  })
  test("without levels it offers the model default only and says why; a set value stays visible", () => {
    expect(effortOptionsWithoutLevels(null)).toEqual([{ value: "", label: "Model default" }])
    expect(effortOptionsWithoutLevels("auto")).toEqual([{ value: "", label: "Model default" }, { value: "auto", label: "Auto (let the model decide)" }])
    expect(effortOptionsWithoutLevels("high")).toEqual([{ value: "", label: "Model default" }, { value: "high", label: "High (not supported by this model)", disabled: true }])
    expect(effortNote(undefined)).toBe(NO_LEVELS_NOTE)
  })
  test("with levels, the note appears only when thinking cannot be turned off", () => {
    expect(effortNote({ levels: ["none", "low", "high"] })).toBeUndefined()
    expect(effortNote({ levels: ["low", "high"] })).toBe(NO_OFF_NOTE)
    expect(effortNote({ levels: ["none", "low"], offAllowed: false })).toBe(NO_OFF_NOTE)
  })
})

describe("New Agent: runs on", () => {
  const caps = { changes: true, librarySkills: true, changeFields: true } as unknown as NonNullable<BotView["capabilities"]>
  const bots: BotView[] = [
    { id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: caps, removable: false, hasKey: false },
    { id: "srv-1", kind: "voxloom", name: "devbox", server: "me@devbox", capabilities: null, problem: "Connecting to devbox…", removable: true, hasKey: false },
    { id: "peer", kind: "a2a", name: "Peer", capabilities: null, removable: true, hasKey: true },
  ]
  test("every engine is a machine, the computer first; one that cannot create says why; an A2A bot is not a machine", () => {
    expect(agentHosts(bots)).toEqual([
      { id: "voxloom", name: "This computer", disabledReason: null, canAddModel: true },
      { id: "srv-1", name: "devbox", disabledReason: "Connecting to devbox…", canAddModel: false },
    ])
  })
  test("choosing another machine keeps what was typed, reads that machine's models, and mints a new submission", () => {
    let state = newAgentReducer(null, { type: "open", botId: "voxloom", submission: "s1", dataDir: "/d", skills: false, canAddModel: true })
    state = newAgentReducer(state, { type: "name", value: "Builder", submission: "s2" })
    state = newAgentReducer(state, { type: "models_loaded", outcome: { status: "listed", models: [{ id: "m", label: "M", isDefault: true }] } })
    state = newAgentReducer(state, { type: "host", botId: "srv-1", submission: "s3", canAddModel: false })
    expect(state).toMatchObject({ botId: "srv-1", name: "Builder", submission: "s3", models: { status: "loading" }, dataDir: null, canAddModel: false })
    // The same machine again changes nothing (the idempotency key stays).
    expect(newAgentReducer(state, { type: "host", botId: "srv-1", submission: "s4", canAddModel: false })).toBe(state)
  })
})
