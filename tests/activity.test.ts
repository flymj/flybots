// What a run did (thinking, tools, calls to other Agents): the channel and its gates, the projection, the timeline state and its words.
import { describe, expect, test } from "bun:test"
import { AgentApiError, type RunActivity } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { BundleService } from "../src/main/bundles.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { toActivityView } from "../src/main/project.ts"
import { Runs } from "../src/main/runs.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { activityRunIds, agentCallOperation, applyActivityPage, MAX_RUNS, noActivity, liveStepText, needsAttention, outcomeFacts, stepRows, toolLabel, toolSubject, type TurnActivity } from "../src/renderer/state/activity.ts"
import { chatReducer, emptyChat, turnsWantingActivity } from "../src/renderer/state/chat.ts"
import { displayBlocks } from "../src/renderer/state/answer-stream.ts"
import { processSummary, stepCount } from "../src/shared/process-summary.ts"
import { CHANNELS, CHANNEL_SURFACES, parsers } from "../src/shared/ipc.ts"
import type { AgentCallView, Result, RunActivityView, RunViewModel } from "../src/shared/model.ts"
import { FakeA2aBackend, FakeBackend, FakeBot, logged, runView, secureDeps } from "./fakes.ts"
import { toRunView } from "../src/main/project.ts"

class ActivityBackend extends FakeBackend {
  asked: Array<{ id: string; after: number | undefined; limit: number | undefined }> = []
  page: unknown = { items: [], agentCalls: [], nextAfter: 0, hasMore: false }
  async runActivity(id: string, options?: { after?: number; limit?: number }): Promise<RunActivity> {
    this.calls.push("runActivity"); this.fail("runActivity"); this.asked.push({ id, after: options?.after, limit: options?.limit })
    return this.page as RunActivity
  }
}

function setup(backend: FakeBackend, kind: "voxloom" | "a2a" = "voxloom") {
  const bot = new FakeBot("bot", backend)
  if (kind === "a2a") Object.defineProperty(bot, "kind", { value: "a2a" })
  const registry = new BackendRegistry([bot])
  const store = new SettingsStore(memorySettingsIo())
  const runs = new Runs(registry)
  const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
  const handlers = createHandlers({
    ...secureDeps(registry), sidecar: { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: undefined, retry: async () => undefined } as never,
    keys: { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never, registry, runs,
    bots: new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } }), settings: new SettingsService({ store, keys: keyStore, desktop: noDesktop }),
    bundles: new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } }),
    store, clipboard: { readText: async () => "" }, appVersion: "0.0.0", openExternal: () => undefined,
  })
  return (payload: unknown, surface: "main" | "quick" = "main") => handlers[CHANNELS.runsActivity](payload, { sink: { send: () => true }, surface }) as Promise<Result<RunActivityView>>
}
const withActivity = (backend: FakeBackend): void => { backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, activity: true } } }

const call = (partial: Partial<AgentCallView> = {}): AgentCallView => ({ callId: "c1", agentName: "Researcher", remote: false, state: "completed", detached: false, childRunId: "child-1", createdAt: 150, updatedAt: 400, reason: null, request: "Find the report", result: "Here it is", question: null, ...partial })
const page = (partial: Partial<RunActivityView> = {}): RunActivityView => ({ items: [], agentCalls: [], nextAfter: 0, hasMore: false, ...partial })

describe("runs.activity", () => {
  test("the payload is a bot, a run and an optional cursor; only the chat window is served", () => {
    expect(parsers[CHANNELS.runsActivity]({ botId: "b", runId: "r" })).toEqual({ botId: "b", runId: "r" })
    expect(parsers[CHANNELS.runsActivity]({ botId: "b", runId: "r", after: 7 })).toEqual({ botId: "b", runId: "r", after: 7 })
    for (const bad of [{ botId: "b" }, { botId: "b", runId: "r", after: -1 }, { botId: "b", runId: "r", after: 1.5 }, { botId: "b", runId: "r", after: "3" }, { botId: "b", runId: "r", limit: 5 }, { botId: "b", runId: "../x" }]) {
      expect(() => parsers[CHANNELS.runsActivity](bad)).toThrow()
    }
    expect(CHANNEL_SURFACES[CHANNELS.runsActivity]).toEqual(["main"])
  })

  test("a server that reports activity is asked with the cursor; the answer is projected", async () => {
    const backend = new ActivityBackend()
    withActivity(backend)
    backend.page = { items: [{ seq: 3, at: 10, kind: "thinking", text: "hm" }], agentCalls: [], nextAfter: 3, hasMore: true }
    const ask = setup(backend)
    expect(await ask({ botId: "bot", runId: "run-1", after: 2 })).toEqual({ ok: true, value: { items: [{ seq: 3, at: 10, kind: "thinking", text: "hm" }], agentCalls: [], nextAfter: 3, hasMore: true } })
    expect(backend.asked).toEqual([{ id: "run-1", after: 2, limit: 500 }])
    expect(await ask({ botId: "bot", runId: "run-1" }, "quick")).toMatchObject({ ok: false, error: { code: "not_granted" } })
    backend.failures.runActivity = [new AgentApiError("scope_required", "This operation requires a management-preset credential.", 403)]
    expect(await ask({ botId: "bot", runId: "run-1" })).toMatchObject({ ok: false, error: { code: "scope_required" } })
  })

  test("an A2A bot, an older server and a backend without the call are refused in the app's words, without a request", async () => {
    const old = new ActivityBackend()
    expect(await setup(old)({ botId: "bot", runId: "r" })).toMatchObject({ ok: false, error: { code: "unsupported", message: expect.stringContaining("voxloom update") } })
    expect(old.asked).toEqual([])
    const peer = new FakeA2aBackend()
    expect(await setup(peer, "a2a")({ botId: "bot", runId: "r" })).toMatchObject({ ok: false, error: { code: "unsupported" } })
    expect(peer.calls).toEqual([])
    const bare = new FakeBackend()
    withActivity(bare)
    expect(await setup(bare)({ botId: "bot", runId: "r" })).toMatchObject({ ok: false, error: { code: "unsupported" } })
  })
})

describe("toActivityView", () => {
  test("known kinds only, every string bounded, no account or Agent id, nothing unknown passed on", () => {
    const view = toActivityView({
      items: [
        { seq: 1, at: 5, kind: "thinking", text: "t".repeat(9_000) },
        { seq: 2, at: 6, kind: "tool", phase: "called", name: "run_command", callId: "c", input: "i".repeat(9_000), secret: "no" },
        { seq: 3, at: 7, kind: "tool", phase: "exploded", name: "x" },
        { seq: 4, at: 8, kind: "notice", code: "model_failover" },
        { seq: 5, at: 9, kind: "notice", code: "something_new" },
        { seq: 6, at: 9, kind: "video", url: "http://x" },
        { seq: 0, at: 9, kind: "thinking", text: "no seq" },
        "garbage", null,
      ],
      agentCalls: [
        { callId: "c1", agent: { ownerAccountId: "owner-uuid", agentId: "agent-id", name: "Researcher" }, remote: false, state: "running", detached: true, childRunId: "child-1", createdAt: 1, updatedAt: 2, reason: null, request: "r".repeat(9_000), result: null, question: "why?", extra: "no" },
        { callId: "c2", agent: {}, remote: true, state: "melting", detached: false, childRunId: "../../etc", createdAt: "x", updatedAt: 2, reason: "because", request: 5, result: "ok", question: null },
        { agent: { name: "no id" } },
      ],
      nextAfter: 6.9, hasMore: "yes",
    } as unknown as RunActivity)
    expect(view.items.map((item) => [item.seq, item.kind])).toEqual([[1, "thinking"], [2, "tool"], [4, "notice"]])
    expect((view.items[0] as { text: string }).text.length).toBe(4_000)
    expect(view.items[1]).toEqual({ seq: 2, at: 6, kind: "tool", phase: "called", name: "run_command", callId: "c", input: "i".repeat(2_000) })
    expect(view.agentCalls).toEqual([
      { callId: "c1", agentName: "Researcher", remote: false, state: "running", detached: true, childRunId: "child-1", createdAt: 1, updatedAt: 2, reason: null, request: "r".repeat(2_000), result: null, question: "why?" },
      { callId: "c2", agentName: null, remote: true, state: "unknown", detached: false, childRunId: null, createdAt: 0, updatedAt: 2, reason: "because", request: "", result: "ok", question: null },
    ])
    expect(JSON.stringify(view)).not.toContain("owner-uuid")
    expect([view.nextAfter, view.hasMore]).toEqual([6, false])
    expect(toActivityView(undefined as unknown as RunActivity)).toEqual({ items: [], agentCalls: [], nextAfter: 0, hasMore: false })
  })
})

describe("the timeline", () => {
  const filled = (): TurnActivity => {
    let activity = applyActivityPage(noActivity, "root", page({
      nextAfter: 9,
      items: [
        { seq: 1, at: 100, kind: "thinking", text: "The user wants a summary." },
        { seq: 2, at: 110, kind: "tool", phase: "called", name: "web_fetch", callId: "t1", input: '{"url":"https://example.com/a"}' },
        { seq: 3, at: 120, kind: "tool", phase: "completed", name: "web_fetch", callId: "t1", summary: "200", output: "page text" },
        { seq: 4, at: 130, kind: "tool", phase: "called", name: "agent_call", callId: "t2", input: '{"operation":"call","message":"Find the report"}' },
        { seq: 5, at: 420, kind: "tool", phase: "completed", name: "agent_call", callId: "t2" },
        { seq: 6, at: 430, kind: "tool", phase: "called", name: "run_command", callId: "t3", input: '{"argv":["ls","-la"]}' },
        { seq: 7, at: 440, kind: "tool", phase: "failed", name: "run_command", callId: "t3", errorCode: "tool_policy_denied", summary: "outside scope" },
        { seq: 8, at: 450, kind: "notice", code: "model_failover" },
        { seq: 9, at: 460, kind: "tool", phase: "called", name: "custom_tool", callId: "t4" },
      ],
      agentCalls: [call()],
    }))
    activity = applyActivityPage(activity, "child-1", page({ nextAfter: 2, items: [{ seq: 1, at: 200, kind: "thinking", text: "Looking for it." }, { seq: 2, at: 210, kind: "tool", phase: "called", name: "read_file", callId: "x", input: '{"path":"report.md"}' }] }))
    return activity
  }

  test("pages merge once by seq, calls are replaced, the cursor only moves forward", () => {
    const first = applyActivityPage(noActivity, "r", page({ items: [{ seq: 1, at: 1, kind: "thinking", text: "a" }], agentCalls: [call({ state: "running" })], nextAfter: 1 }))
    const again = applyActivityPage(first, "r", page({ items: [{ seq: 1, at: 1, kind: "thinking", text: "a" }, { seq: 2, at: 2, kind: "thinking", text: "b" }], agentCalls: [call({ state: "completed" })], nextAfter: 2 }))
    expect(again.runs.r!.items.map((item) => item.seq)).toEqual([1, 2])
    expect(again.runs.r!.agentCalls[0]!.state).toBe("completed")
    expect(applyActivityPage(again, "r", page({ nextAfter: 0 })).runs.r!.after).toBe(2)
  })

  test("the runs to read: the turn's own, then the called Agents', breadth first, bounded, never twice", () => {
    expect(activityRunIds(filled(), "root")).toEqual(["root", "child-1"])
    let loop = applyActivityPage(noActivity, "a", page({ agentCalls: [call({ callId: "1", childRunId: "b" }), call({ callId: "2", childRunId: null })] }))
    loop = applyActivityPage(loop, "b", page({ agentCalls: [call({ callId: "3", childRunId: "a" }), call({ callId: "4", childRunId: "c" })] }))
    expect(activityRunIds(loop, "a")).toEqual(["a", "b", "c"])
    const wide = applyActivityPage(noActivity, "a", page({ agentCalls: Array.from({ length: 40 }, (_unused, index) => call({ callId: `c${index}`, childRunId: `r${index}` })) }))
    expect(activityRunIds(wide, "a").length).toBe(MAX_RUNS)
  })

  test("rows: tools paired with their outcome, the Agent's notes in time order, the call as a card with the other Agent's steps inside", () => {
    const rows = stepRows(filled(), "root", { live: false, notes: [{ key: "n1", at: 125, text: "I found the page; asking the researcher." }] })
    expect(rows.map((row) => row.kind)).toEqual(["tool", "note", "call", "tool", "notice", "tool"])
    expect(rows[0]).toMatchObject({ kind: "tool", state: "done", label: "Read a web page", subject: "https://example.com/a", output: "page text", summary: "200" })
    // The agent_call tool rows are the card: they are not listed a second time.
    expect(rows.filter((row) => row.kind === "tool" && row.name === "agent_call")).toEqual([])
    const card = rows[2]!
    expect(card).toMatchObject({ kind: "call", title: "Asked Researcher", stateText: "answered", tone: "ok", stepsNote: null })
    expect(card.kind === "call" && card.steps.map((row) => [row.kind, row.kind === "tool" ? row.label : ""])).toEqual([["tool", "Read a file"]])
    expect(rows[3]).toMatchObject({ kind: "tool", state: "failed", label: "Ran a command", subject: "ls -la", errorCode: "tool_policy_denied", summary: "outside scope" })
    expect(rows[4]).toMatchObject({ kind: "notice", text: expect.stringContaining("backup model") })
    expect(rows[5]).toMatchObject({ kind: "tool", state: "done", label: "Used custom_tool" })
    // While the run is going, a tool without an outcome is running.
    expect(stepRows(filled(), "root", { live: true }).at(-1)).toMatchObject({ kind: "tool", state: "running", label: "Using custom_tool" })
  })

  test("a call whose Agent runs elsewhere, or under another account, says why its steps are not shown; without call cards the tool rows stay", () => {
    const remote = applyActivityPage(noActivity, "r", page({ agentCalls: [call({ remote: true, childRunId: null, agentName: null, state: "input_required", question: "Which day?" })] }))
    expect(stepRows(remote, "r", { live: true })[0]).toMatchObject({ kind: "call", title: "Asking a remote Agent", stateText: "it asked a question back", tone: "wait", stepsNote: expect.stringContaining("somewhere else") })
    const foreign = chatReducer(chatReducer({ notice: null, turns: [] }, { type: "sending", key: "k", input: "hi" }), { type: "started", key: "k", run: toRunView(runView({ taskId: "r" })) })
    const marked = chatReducer(chatReducer(foreign, { type: "activity_page", runId: "r", target: "r", page: page({ agentCalls: [call({ state: "failed", reason: "agent_call_timed_out" })] }) }), { type: "activity_unreadable", runId: "r", target: "child-1" })
    expect(stepRows(marked.turns[0]!.activity, "r", { live: false })[0]).toMatchObject({ kind: "call", stateText: "failed: agent_call_timed_out", tone: "bad", stepsNote: expect.stringContaining("another account") })
    const lookup = applyActivityPage(noActivity, "r", page({ items: [{ seq: 1, at: 1, kind: "tool", phase: "called", name: "agent_call.list", callId: "a" }, { seq: 2, at: 2, kind: "tool", phase: "completed", name: "agent_call.list", callId: "a" }] }))
    expect(stepRows(lookup, "r", { live: false })).toMatchObject([{ kind: "tool", label: "Looked at the Agents it can ask" }])
  })

  test("words: operations, subjects, labels and the one-line summary", () => {
    expect(agentCallOperation("agent_call.submit", undefined)).toBe("submit")
    expect(agentCallOperation("agent_call", '{"operation":"wait"}')).toBe("wait")
    expect(agentCallOperation("web_fetch", undefined)).toBeNull()
    expect(toolSubject('{"purpose":"  check   the date "}')).toBe("check the date")
    expect(toolSubject('{"x":1}')).toBe("")
    expect(toolSubject("not json")).toBe("")
    expect(toolLabel("web_search", "running")).toBe("Searching the web")
    expect(toolLabel("agent_call.call", "done")).toBe("Asked another Agent")
    const rows = stepRows(filled(), "root", { live: false })
    expect(outcomeFacts(rows)).toEqual({ asked: ["Researcher"], filesChanged: 0, failed: 1 })
    expect(processSummary({ durationMs: 74_000, steps: 2, ...outcomeFacts(rows) })).toBe("Worked for 1m 14s · 2 steps · asked Researcher · 1 failed")
    // Nothing that was not read is counted.
    expect(processSummary({ durationMs: 74_000, updates: 2 })).toBe("Worked for 1m 14s · 2 updates")
    expect(processSummary({})).toBe("Run details")
    expect(liveStepText(stepRows(filled(), "root", { live: true }), "Working…")).toBe("Using custom_tool…")
    expect(liveStepText([], "Working…")).toBe("Working…")
  })

  test("a step is a piece of prose with the work after it; work before any prose is a step too", () => {
    expect(stepCount([])).toBe(0)
    expect(stepCount(["prose", "work", "work", "prose"])).toBe(2)
    expect(stepCount(["work", "prose", "work"])).toBe(2)
  })

  test("a file counts as changed only when a write succeeded, once per path", () => {
    const write = (seq: number, id: string, phase: "completed" | "failed", path: string) => [
      { seq, at: seq, kind: "tool" as const, phase: "called" as const, name: "edit_file", callId: id, input: JSON.stringify({ path }) },
      { seq: seq + 1, at: seq + 1, kind: "tool" as const, phase, name: "edit_file", callId: id },
    ]
    const rows = stepRows(applyActivityPage(noActivity, "r", page({ items: [...write(1, "a", "completed", "a.ts"), ...write(3, "b", "completed", "a.ts"), ...write(5, "c", "failed", "b.ts")] })), "r", { live: false })
    expect(outcomeFacts(rows)).toMatchObject({ filesChanged: 1, failed: 1 })
    // Nothing later made the last failure good: it is shown even while folded. An earlier one that was made good is not.
    expect([...needsAttention(rows)]).toEqual(["r:5"])
    const recovered = stepRows(applyActivityPage(noActivity, "r", page({ items: [...write(1, "a", "failed", "a.ts"), ...write(3, "b", "completed", "a.ts")] })), "r", { live: false })
    expect([...needsAttention(recovered)]).toEqual([])

  })
})

describe("the chat keeps a turn's steps", () => {
  const view = (status: string, runId = "run-1"): RunViewModel => toRunView(runView({ taskId: runId, status }))

  test("technical details are read only when opened and retained on reload", () => {
    let chat = chatReducer(emptyChat, { type: "history", turns: [{ input: "old", run: view("completed", "old-1") }, { input: "going", run: view("running", "live-1") }] })
    expect(turnsWantingActivity(chat)).toEqual([])
    chat = chatReducer(chat, { type: "activity_want", key: "run:old-1" })
    expect(chat.turns[0]!.activity).toMatchObject({ wanted: true, opened: true })
    expect(turnsWantingActivity(chat).map((turn) => turn.runId)).toEqual(["old-1"])
    chat = chatReducer(chat, { type: "activity_page", runId: "old-1", target: "old-1", page: page({ items: [{ seq: 1, at: 1, kind: "thinking", text: "x" }], nextAfter: 1 }) })
    chat = chatReducer(chat, { type: "activity_done", runId: "old-1" })
    expect(turnsWantingActivity(chat)).toEqual([])
    // A reload of the history keeps what was read.
    chat = chatReducer(chat, { type: "history", turns: [{ input: "old", run: view("completed", "old-1") }] })
    expect(chat.turns[0]!.activity.runs["old-1"]!.items.length).toBe(1)
    chat = chatReducer(chatReducer(emptyChat, { type: "sending", key: "k", input: "hi" }), { type: "started", key: "k", run: view("running") })
    expect(chat.turns[0]!.activity.wanted).toBe(false)
    chat = chatReducer(chat, { type: "activity_done", runId: "run-1", error: "no" })
    expect(chat.turns[0]!.activity).toMatchObject({ complete: true, error: "no" })
  })

  test("what the Agent wrote along the way carries the time it was logged, so it can sit between the steps", () => {
    let chat = chatReducer(chatReducer(emptyChat, { type: "sending", key: "k", input: "hi" }), { type: "started", key: "k", run: view("running") })
    chat = chatReducer(chat, { type: "event", runId: "run-1", event: { ...logged(1, { kind: "body.commit", outputId: "o1", text: "Checking the page.", purpose: "progress" }), at: 1_234 } })
    expect(displayBlocks(chat.turns[0]!.answer)).toEqual([{ kind: "progress", text: "Checking the page.", streaming: false, key: "c0:o1", at: 1_234 }])
  })
})
