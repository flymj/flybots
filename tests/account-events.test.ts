// The account event service against a fake backend: what it subscribes to, when, how it resumes, and what crosses.
import { describe, expect, test } from "bun:test"
import { AccountEventsService, hintKindOf, type EngineProbe } from "../src/main/account-events.ts"
import { AgentApiError, type AccountEventMessage } from "../vendor/voxloom-agent-client/src/index.ts"
import type { A2aApprovalNotice, WakeStartedNotice } from "../src/shared/model.ts"
import { ACCOUNT_HINT_KINDS, CHANNELS, CHANNEL_SURFACES, EVENT_ACCOUNT_CHANGED, EVENT_SURFACES, parseAccountHint, type AccountHint } from "../src/shared/ipc.ts"
import { agentPollMs, AGENT_POLL_MS, AGENT_POLL_SAFETY_NET_MS, readsForHint } from "../src/renderer/state/account-refresh.ts"
import { effortChangeText, effortRefusalStale } from "../src/renderer/state/agent-effort.ts"
import { modelChangeText } from "../src/renderer/state/agent-model.ts"
import { sleep, waitFor } from "./helpers.ts"

/** A stream the test feeds by hand; `accountEvents` records the cursor it was opened with. */
class FakeStream {
  opened: Array<{ after: number | undefined }> = []
  failWith: Error | null = null
  #queue: AccountEventMessage[] = []
  #wake: (() => void) | null = null
  push(...messages: AccountEventMessage[]): void { this.#queue.push(...messages); this.#wake?.() }
  async *open(options: { after?: number; signal?: AbortSignal } = {}): AsyncGenerator<AccountEventMessage> {
    this.opened.push({ after: options.after })
    if (this.failWith !== null) throw this.failWith
    for (;;) {
      while (this.#queue.length > 0) yield this.#queue.shift()!
      if (options.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" })
      await new Promise<void>((resolve) => { this.#wake = resolve; options.signal?.addEventListener("abort", () => resolve(), { once: true }) })
    }
  }
}

function fakeBot(id: string, kind: "voxloom" | "a2a", stream: FakeStream, options: { capable?: boolean } = {}) {
  const calls = { backend: 0, refresh: 0, meta: 0 }
  return {
    id, kind, name: id, calls,
    async backend() {
      calls.backend++
      return {
        meta: async () => { calls.meta++; return { capabilities: { accountEvents: options.capable !== false } } },
        accountEvents: (o?: { after?: number; signal?: AbortSignal }) => stream.open(o),
      } as never
    },
    async refreshCredential() { calls.refresh++; return true },
    async describe() { throw new Error("unused") },
  }
}

function setup(bots: ReturnType<typeof fakeBot>[], engines: EngineProbe[], extra: { onWakeStarted?: (notice: WakeStartedNotice) => void; onA2aApproval?: (notice: A2aApprovalNotice) => void } = {}) {
  const hints: AccountHint[] = []
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = []
  let now = 0
  const byId = new Map(bots.map((bot) => [bot.id, bot]))
  const waits: number[] = []
  const service = new AccountEventsService({
    registry: { get: (id) => byId.get(id) as never, has: (id) => byId.has(id) },
    engines: () => engines,
    emit: (hint) => hints.push(hint),
    coalesceMs: 300,
    ...extra,
    backoffMs: (n) => { waits.push(n); return 1_000 * n },
    schedule: (fn, ms) => { const timer = { at: now + ms, fn, live: true }; timers.push(timer); return () => { timer.live = false } },
  })
  /** Moves the fake clock; fires due timers in order. */
  const advance = async (ms: number): Promise<void> => {
    const to = now + ms
    for (;;) {
      const due = timers.filter((t) => t.live && t.at <= to).sort((a, b) => a.at - b.at)[0]
      if (due === undefined) break
      due.live = false; now = due.at; due.fn(); await sleep(0)
    }
    now = to
  }
  return { service, hints, advance, waits, byId, engines }
}
const ready = (seq = 5): AccountEventMessage => ({ type: "ready", seq })
const agent = (seq: number): AccountEventMessage => ({ type: "agent.changed", seq, at: 1, ownerAccountId: "acct-secret", agentId: "agent-secret", revision: 2 } as AccountEventMessage)

describe("account events service", () => {
  test("subscribes when a VoxLoom engine is ready, not before", async () => {
    const stream = new FakeStream()
    const bot = fakeBot("voxloom", "voxloom", stream)
    const engines: EngineProbe[] = [{ botId: "voxloom", generation: null }]
    const t = setup([bot], engines)
    t.service.reconcile()
    await sleep(5)
    expect(stream.opened).toEqual([])
    engines[0] = { botId: "voxloom", generation: "g1" }
    t.service.reconcile()
    await waitFor(() => stream.opened.length === 1)
    expect(stream.opened[0]).toEqual({ after: undefined })
    t.service.stop()
  })

  test("never subscribes for an A2A bot or an engine without the capability", async () => {
    const a2a = new FakeStream(), old = new FakeStream()
    const bots = [fakeBot("a2a-1", "a2a", a2a), fakeBot("voxloom", "voxloom", old, { capable: false })]
    const t = setup(bots, [{ botId: "a2a-1", generation: "g" }, { botId: "voxloom", generation: "g1" }])
    t.service.reconcile()
    await waitFor(() => bots[1]!.calls.meta === 1)
    await sleep(5)
    expect(a2a.opened).toEqual([])
    expect(bots[0]!.calls.backend).toBe(0)
    expect(old.opened).toEqual([])
    // Asking again with the same engine does not ask the engine again; a new generation (restart) does.
    t.service.reconcile()
    await sleep(5)
    expect(bots[1]!.calls.meta).toBe(1)
    t.engines[1] = { botId: "voxloom", generation: "g2" }
    t.service.reconcile()
    await waitFor(() => bots[1]!.calls.meta === 2)
    t.service.stop()
  })

  test("only the narrow view crosses: no account id, Agent id, revision or sequence number", async () => {
    const stream = new FakeStream()
    const t = setup([fakeBot("voxloom", "voxloom", stream)], [{ botId: "voxloom", generation: "g1" }])
    t.service.reconcile()
    await waitFor(() => stream.opened.length === 1)
    stream.push(ready(), agent(6), { type: "models.changed", seq: 7, at: 1 }, { type: "change.pending", seq: 8, at: 1, changeId: "chg-secret" } as AccountEventMessage, { type: "change.settled", seq: 9, at: 1, changeId: "chg-secret", state: "applied" } as AccountEventMessage, { type: "something.new", seq: 10, x: 1 })
    await waitFor(() => t.hints.length === 3)
    expect(t.hints).toEqual([{ botId: "voxloom", kind: "agents" }, { botId: "voxloom", kind: "models" }, { botId: "voxloom", kind: "changes" }])
    const wire = JSON.stringify(t.hints)
    for (const secret of ["acct-secret", "agent-secret", "chg-secret", "seq", "revision", "token", "origin"]) expect(wire).not.toContain(secret)
    for (const hint of t.hints) expect(Object.keys(hint).sort()).toEqual(["botId", "kind"])
    t.service.stop()
  })

  test("coalesces: at most one hint per kind per bot per window, and a burst is not lost", async () => {
    const stream = new FakeStream()
    const t = setup([fakeBot("voxloom", "voxloom", stream)], [{ botId: "voxloom", generation: "g1" }])
    t.service.reconcile()
    await waitFor(() => stream.opened.length === 1)
    stream.push(ready(), agent(6), agent(7), agent(8), { type: "models.changed", seq: 9, at: 1 })
    await waitFor(() => t.hints.length === 2)
    expect(t.hints).toEqual([{ botId: "voxloom", kind: "agents" }, { botId: "voxloom", kind: "models" }])
    await t.advance(300)
    // The two further agent frames inside the window became one trailing hint.
    expect(t.hints.filter((h) => h.kind === "agents")).toHaveLength(2)
    expect(t.hints.filter((h) => h.kind === "models")).toHaveLength(1)
    await t.advance(300)
    await t.advance(300)
    expect(t.hints).toHaveLength(3)
    // Quiet again: the next one is immediate.
    stream.push(agent(10))
    await waitFor(() => t.hints.length === 4)
    t.service.stop()
  })
})

describe("account events service: restarts", () => {
  /** A backend whose stream ends with an error on demand. */
  function flaky() {
    const opened: Array<number | undefined> = []
    let fail: Error | null = null
    let nextFrames: AccountEventMessage[][] = []
    const bot = {
      id: "voxloom", kind: "voxloom" as const, name: "v", refreshes: 0,
      async backend() {
        return {
          meta: async () => ({ capabilities: { accountEvents: true } }),
          accountEvents: async function* (o?: { after?: number }) {
            opened.push(o?.after)
            for (const frame of nextFrames.shift() ?? []) yield frame
            if (fail !== null) throw fail
            await new Promise(() => undefined)
          },
        } as never
      },
      async refreshCredential() { bot.refreshes++; return true },
      async describe() { throw new Error("unused") },
    }
    return { bot, opened, setFail: (e: Error | null) => { fail = e }, frames: (...f: AccountEventMessage[][]) => { nextFrames = f } }
  }

  test("after a final error: backoff grows, then it resumes with the last seq it saw", async () => {
    const f = flaky()
    f.frames([ready(5), agent(6), agent(7)])
    f.setFail(new AgentApiError("unavailable", "down", 503))
    const t = setup([f.bot as never], [{ botId: "voxloom", generation: "g1" }])
    t.service.reconcile()
    await waitFor(() => f.opened.length === 1)
    await waitFor(() => t.waits.length === 1)
    expect(f.opened).toEqual([undefined])
    await t.advance(1_000)
    await waitFor(() => f.opened.length === 2)
    expect(f.opened[1]).toBe(7)
    await waitFor(() => t.waits.length === 2)
    expect(t.waits).toEqual([1, 2])
    await t.advance(2_000)
    await waitFor(() => f.opened.length === 3)
    expect(f.opened[2]).toBe(7)
    t.service.stop()
  })

  test("unauthorized refreshes the credential once per failure and retries", async () => {
    const f = flaky()
    f.setFail(new AgentApiError("unauthorized", "no", 401))
    const t = setup([f.bot as never], [{ botId: "voxloom", generation: "g1" }])
    t.service.reconcile()
    await waitFor(() => f.bot.refreshes === 1)
    await t.advance(1_000)
    await waitFor(() => f.opened.length === 2)
    t.service.stop()
  })

  test("a route the engine does not have ends the attempts until it restarts", async () => {
    const f = flaky()
    f.setFail(new AgentApiError("not_found", "no route", 404))
    const engines: EngineProbe[] = [{ botId: "voxloom", generation: "g1" }]
    const t = setup([f.bot as never], engines)
    t.service.reconcile()
    await waitFor(() => f.opened.length === 1)
    await sleep(5)
    t.service.reconcile()
    await t.advance(60_000)
    expect(f.opened).toHaveLength(1)
    expect(t.waits).toEqual([])
    engines[0] = { botId: "voxloom", generation: "g2" }
    t.service.reconcile()
    await waitFor(() => f.opened.length === 2)
    t.service.stop()
  })

  test("a rotated key (new generation) replaces the subscription and keeps the cursor; a restarted engine's reset is a hint", async () => {
    const f = flaky()
    f.frames([ready(5), agent(6)], [{ type: "reset", seq: 2 } as AccountEventMessage])
    const engines: EngineProbe[] = [{ botId: "voxloom", generation: "g1" }]
    const t = setup([f.bot as never], engines)
    t.service.reconcile()
    await waitFor(() => f.opened.length === 1)
    await waitFor(() => t.hints.length === 1)
    engines[0] = { botId: "voxloom", generation: "g2" }
    t.service.reconcile()
    await waitFor(() => f.opened.length === 2)
    expect(f.opened[1]).toBe(6)
    await waitFor(() => t.hints.some((h) => h.kind === "reset"))
    t.service.stop()
  })

  test("stops when the engine stops and when the bot is removed", async () => {
    const f = flaky()
    const engines: EngineProbe[] = [{ botId: "voxloom", generation: "g1" }]
    const t = setup([f.bot as never], engines)
    t.service.reconcile()
    await waitFor(() => t.service.active.length === 1)
    engines[0] = { botId: "voxloom", generation: null }
    t.service.reconcile()
    expect(t.service.active).toEqual([])
    engines[0] = { botId: "voxloom", generation: "g1" }
    t.service.reconcile()
    await waitFor(() => t.service.active.length === 1)
    t.byId.delete("voxloom")
    t.service.reconcile()
    expect(t.service.active).toEqual([])
    t.service.stop()
  })

  test("a hint pending in the window is dropped with the bot, and stop() cancels timers", async () => {
    const stream = new FakeStream()
    const t = setup([fakeBot("voxloom", "voxloom", stream)], [{ botId: "voxloom", generation: "g1" }])
    t.service.reconcile()
    await waitFor(() => stream.opened.length === 1)
    stream.push(ready(), agent(6), agent(7))
    await waitFor(() => t.hints.length === 1)
    t.byId.delete("voxloom")
    t.service.reconcile()
    await t.advance(1_000)
    expect(t.hints).toHaveLength(1)
    t.service.stop()
  })
})

describe("hint mapping, wire shape and renderer policy", () => {
  test("frames map to the four page kinds; control frames and unknown types to none", () => {
    expect(hintKindOf({ type: "agent.changed", seq: 1 })).toBe("agents")
    expect(hintKindOf({ type: "models.changed", seq: 1 })).toBe("models")
    expect(hintKindOf({ type: "change.pending", seq: 1 })).toBe("changes")
    expect(hintKindOf({ type: "change.settled", seq: 1 })).toBe("changes")
    expect(hintKindOf({ type: "reset", seq: 1 })).toBe("reset")
    expect(hintKindOf({ type: "a2a.approval", seq: 1 })).toBe("a2a_approval")
    expect(hintKindOf({ type: "ready", seq: 1 })).toBeNull()
    expect(hintKindOf({ type: "future.thing", seq: 1 })).toBeNull()
  })

  test("parseAccountHint takes exactly { botId, kind } and nothing else", () => {
    for (const kind of ACCOUNT_HINT_KINDS.filter((k) => k !== "pins" && k !== "dream" && k !== "wake" && k !== "a2a_approval")) expect(parseAccountHint({ botId: "voxloom", kind })).toEqual({ botId: "voxloom", kind })
    expect(parseAccountHint({ botId: "voxloom", kind: "agents", seq: 3 })).toBeNull()
    expect(parseAccountHint({ botId: "voxloom", kind: "agents", agentId: "a" })).toBeNull()
    expect(parseAccountHint({ botId: "voxloom" })).toBeNull()
    expect(parseAccountHint({ botId: "voxloom", kind: "everything" })).toBeNull()
    expect(parseAccountHint({ botId: "a b", kind: "agents" })).toBeNull()
    expect(parseAccountHint({ botId: 3, kind: "agents" })).toBeNull()
    expect(parseAccountHint(null)).toBeNull()
    expect(parseAccountHint([])).toBeNull()
    expect(parseAccountHint("agents")).toBeNull()
  })

  test("the event goes to the chat window only, is not an invoke channel, and every event has a surface list", () => {
    expect(EVENT_SURFACES[EVENT_ACCOUNT_CHANGED]).toEqual(["main"])
    expect(Object.values(CHANNELS) as string[]).not.toContain(EVENT_ACCOUNT_CHANGED)
    expect(Object.keys(CHANNEL_SURFACES)).not.toContain(EVENT_ACCOUNT_CHANGED)
    for (const [event, surfaces] of Object.entries(EVENT_SURFACES)) { expect(event.startsWith("flybots:")).toBe(true); expect(surfaces.length).toBeGreaterThan(0) }
    // The secure-input window gets no account news.
    expect(EVENT_SURFACES[EVENT_ACCOUNT_CHANGED]).not.toContain("secure")
  })

  test("polling: a slow safety net only for an engine with the account event stream", () => {
    expect(agentPollMs({ accountEvents: true })).toBe(AGENT_POLL_SAFETY_NET_MS)
    expect(AGENT_POLL_SAFETY_NET_MS).toBe(120_000)
    expect(agentPollMs({ accountEvents: false })).toBe(AGENT_POLL_MS)
    expect(agentPollMs({})).toBe(15_000)
    expect(agentPollMs(null)).toBe(15_000)
    expect(agentPollMs(undefined)).toBe(15_000)
    // Another computer of the person may be writing in the same conversation.
    expect(agentPollMs({ accountEvents: true }, true)).toBe(10_000)
  })

  test("which reads a hint asks for: models, changes and watches only for the selected bot; reset is all", () => {
    expect(readsForHint({ botId: "a", kind: "agents" }, "b")).toEqual({ agents: true, models: false, changes: false, watches: false })
    expect(readsForHint({ botId: "a", kind: "agents" }, "a")).toEqual({ agents: true, models: false, changes: false, watches: false })
    expect(readsForHint({ botId: "a", kind: "models" }, "a")).toEqual({ agents: true, models: true, changes: false, watches: false })
    expect(readsForHint({ botId: "a", kind: "models" }, "b")).toEqual({ agents: true, models: false, changes: false, watches: false })
    expect(readsForHint({ botId: "a", kind: "changes" }, "a")).toEqual({ agents: false, models: false, changes: true, watches: false })
    expect(readsForHint({ botId: "a", kind: "changes" }, "b")).toEqual({ agents: false, models: false, changes: false, watches: false })
    expect(readsForHint({ botId: "a", kind: "watches" }, "a")).toEqual({ agents: false, models: false, changes: false, watches: true })
    expect(readsForHint({ botId: "a", kind: "watches" }, "b")).toEqual({ agents: false, models: false, changes: false, watches: false })
    expect(readsForHint({ botId: "a", kind: "reset" }, "a")).toEqual({ agents: true, models: true, changes: true, watches: true })
    expect(readsForHint({ botId: "a", kind: "reset" }, null)).toEqual({ agents: true, models: false, changes: false, watches: false })
  })

  test("the save-time refusal shows the server's sentence, not the generic fallback", () => {
    const sentence = "Model m1 does not offer thinkingEffort high; it offers: low, medium (or null / \"auto\")."
    const effort = effortChangeText({ code: "invalid_arguments", message: sentence })
    expect(effort).toContain(sentence)
    expect(effort).not.toContain("(invalid_arguments)")
    const model = modelChangeText({ code: "invalid_arguments", message: sentence })
    expect(model).toContain(sentence)
    expect(model).not.toContain("(invalid_arguments)")
    expect(effortRefusalStale({ code: "invalid_arguments", message: "x" })).toBe(true)
    expect(effortRefusalStale({ code: "revision_conflict", message: "x" })).toBe(false)
  })
})

describe("group hints", () => {
  const groupEvent = (seq: number, type: "group.changed" | "group.activity", groupId: string): AccountEventMessage => ({ type, seq, at: 1, groupId, ...(type === "group.activity" ? { groupSeq: 41 } : {}) } as AccountEventMessage)
  const G1 = "G0000000000000000000000001", G2 = "G0000000000000000000000002"

  test("group.changed and group.activity are `groups` hints that name the group and nothing else: no sequence number", async () => {
    expect(hintKindOf({ type: "group.changed", seq: 1 })).toBe("groups")
    expect(hintKindOf({ type: "group.activity", seq: 1 })).toBe("groups")
    const stream = new FakeStream()
    const t = setup([fakeBot("voxloom", "voxloom", stream)], [{ botId: "voxloom", generation: "g1" }])
    t.service.reconcile()
    await waitFor(() => stream.opened.length === 1)
    stream.push(ready(), groupEvent(6, "group.activity", G1))
    await waitFor(() => t.hints.length === 1)
    expect(t.hints[0]).toEqual({ botId: "voxloom", kind: "groups", groupId: G1 })
    expect(JSON.stringify(t.hints)).not.toContain("41")
    t.service.stop()
  })

  test("a burst in one group is coalesced; another group is not hidden by it", async () => {
    const stream = new FakeStream()
    const t = setup([fakeBot("voxloom", "voxloom", stream)], [{ botId: "voxloom", generation: "g1" }])
    t.service.reconcile()
    await waitFor(() => stream.opened.length === 1)
    stream.push(ready(), groupEvent(6, "group.activity", G1), groupEvent(7, "group.activity", G1), groupEvent(8, "group.activity", G1), groupEvent(9, "group.changed", G2))
    await waitFor(() => t.hints.length === 2)
    expect(t.hints).toEqual([{ botId: "voxloom", kind: "groups", groupId: G1 }, { botId: "voxloom", kind: "groups", groupId: G2 }])
    await t.advance(300)
    expect(t.hints.filter((hint) => hint.kind === "groups" && hint.groupId === G1)).toHaveLength(2)
    expect(t.hints.filter((hint) => hint.kind === "groups" && hint.groupId === G2)).toHaveLength(1)
    t.service.stop()
  })

  test("a malformed group id is dropped from the hint (the hint still says groups changed); parseAccountHint takes only a well-formed groupId", async () => {
    const stream = new FakeStream()
    const t = setup([fakeBot("voxloom", "voxloom", stream)], [{ botId: "voxloom", generation: "g1" }])
    t.service.reconcile()
    await waitFor(() => stream.opened.length === 1)
    stream.push(ready(), groupEvent(6, "group.changed", "../etc/passwd"))
    await waitFor(() => t.hints.length === 1)
    expect(t.hints[0]).toEqual({ botId: "voxloom", kind: "groups" })
    t.service.stop()
    expect(parseAccountHint({ botId: "voxloom", kind: "groups" })).toEqual({ botId: "voxloom", kind: "groups" })
    expect(parseAccountHint({ botId: "voxloom", kind: "groups", groupId: G1 })).toEqual({ botId: "voxloom", kind: "groups", groupId: G1 })
    expect(parseAccountHint({ botId: "voxloom", kind: "groups", groupId: "short" })).toBeNull()
    expect(parseAccountHint({ botId: "voxloom", kind: "groups", groupSeq: 3 })).toBeNull()
    expect(parseAccountHint({ botId: "voxloom", kind: "agents", groupId: G1 })).toBeNull()
    expect(parseAccountHint({ botId: "voxloom", kind: "groups", groupId: G1, seq: 1 })).toBeNull()
  })
})

describe("account events: pins and the Dream (group memory)", () => {
  test("pin.changed names the group and dream.report the Agent; nothing else of the frame crosses; bursts coalesce per group and per Agent", async () => {
    const G = "A".repeat(26)
    const H = "B".repeat(26)
    const stream = new FakeStream()
    const t = setup([fakeBot("voxloom", "voxloom", stream)], [{ botId: "voxloom", generation: "g1" }])
    t.service.reconcile()
    await waitFor(() => stream.opened.length === 1)
    const pin = (seq: number, groupId: string): AccountEventMessage => ({ type: "pin.changed", seq, at: 1, groupId } as AccountEventMessage)
    const dream = (seq: number, agentId: string): AccountEventMessage => ({ type: "dream.report", seq, at: 1, ownerAccountId: "acct-1", agentId, reportId: "gdr_secret_report" } as AccountEventMessage)
    stream.push(ready(), pin(6, G), pin(7, G), pin(8, H), dream(9, "a1"), dream(10, "a2"), { type: "pin.changed", seq: 11, at: 1, groupId: "bad" } as AccountEventMessage, { type: "dream.report", seq: 12, at: 1, ownerAccountId: "acct-1" } as AccountEventMessage)
    await waitFor(() => t.hints.length === 4)
    expect(t.hints).toEqual([
      { botId: "voxloom", kind: "pins", groupId: G }, { botId: "voxloom", kind: "pins", groupId: H },
      { botId: "voxloom", kind: "dream", agent: { ownerAccountId: "acct-1", agentId: "a1" } }, { botId: "voxloom", kind: "dream", agent: { ownerAccountId: "acct-1", agentId: "a2" } },
    ])
    expect(JSON.stringify(t.hints)).not.toMatch(/gdr_secret_report|seq|reportId/u)
    // The second pin.changed of group G arrived inside the window: it comes once more when the window ends.
    await t.advance(300)
    await waitFor(() => t.hints.filter((hint) => hint.kind === "pins" && hint.groupId === G).length === 2)
    t.service.stop()
  })
})

describe("account events: the engine wakes an Agent in a conversation", () => {
  const started = (seq: number, conversationId: string, extra: Record<string, unknown> = {}): AccountEventMessage =>
    ({ type: "conversation.run_started", seq, at: 1, conversationId, ownerAccountId: "acct-1", agentId: "a1", runId: "run-secret-1", origin: "wake", ...extra } as AccountEventMessage)

  test("conversation.run_started becomes a wake hint naming the Agent and the conversation; the run id stays in main; every wake crosses, none is coalesced", async () => {
    const stream = new FakeStream()
    const notices: unknown[] = []
    const t = setup([fakeBot("voxloom", "voxloom", stream)], [{ botId: "voxloom", generation: "g1" }], { onWakeStarted: (notice) => notices.push(notice) })
    t.service.reconcile()
    await waitFor(() => stream.opened.length === 1)
    stream.push(ready(), started(6, "conv-1"), started(7, "conv-2"), started(8, "conv-1"))
    await waitFor(() => t.hints.length === 3)
    expect(t.hints).toEqual([
      { botId: "voxloom", kind: "wake", agent: { ownerAccountId: "acct-1", agentId: "a1" }, conversationId: "conv-1" },
      { botId: "voxloom", kind: "wake", agent: { ownerAccountId: "acct-1", agentId: "a1" }, conversationId: "conv-2" },
      { botId: "voxloom", kind: "wake", agent: { ownerAccountId: "acct-1", agentId: "a1" }, conversationId: "conv-1" },
    ])
    expect(JSON.stringify(t.hints)).not.toMatch(/run-secret|seq|runId/u)
    expect(notices).toEqual([
      { botId: "voxloom", ownerAccountId: "acct-1", agentId: "a1", conversationId: "conv-1" },
      { botId: "voxloom", ownerAccountId: "acct-1", agentId: "a1", conversationId: "conv-2" },
      { botId: "voxloom", ownerAccountId: "acct-1", agentId: "a1", conversationId: "conv-1" },
    ])
    for (const hint of t.hints) expect(parseAccountHint(hint)).toEqual(hint)
    t.service.stop()
  })

  test("a frame that is not a wake, or lacks its subject, tells the page nothing", async () => {
    const stream = new FakeStream()
    const t = setup([fakeBot("voxloom", "voxloom", stream)], [{ botId: "voxloom", generation: "g1" }])
    t.service.reconcile()
    await waitFor(() => stream.opened.length === 1)
    stream.push(ready(), started(6, "conv-1", { origin: "user" }), started(7, "bad id!"), started(8, "conv-1", { agentId: 4 }), started(9, "conv-1"))
    await waitFor(() => t.hints.length === 1)
    await sleep(10)
    expect(t.hints).toHaveLength(1)
    t.service.stop()
  })

  test("the wake hint's wire shape is exact and wake reads no list by itself", () => {
    const hint = { botId: "voxloom", kind: "wake", agent: { ownerAccountId: "o", agentId: "a" }, conversationId: "c-1" }
    expect(parseAccountHint(hint)).toEqual(hint as AccountHint)
    expect(parseAccountHint({ ...hint, runId: "r" })).toBeNull()
    expect(parseAccountHint({ botId: "voxloom", kind: "wake" })).toBeNull()
    expect(parseAccountHint({ ...hint, conversationId: "../x" })).toBeNull()
    expect(parseAccountHint({ ...hint, agent: { ownerAccountId: "o", agentId: "a", extra: 1 } })).toBeNull()
    expect(readsForHint(hint as AccountHint, "voxloom")).toEqual({ agents: false, models: false, changes: false, watches: false })
  })
})

describe("account events: an inbound A2A task waits for the owner's approval", () => {
  const parked = (seq: number, taskId: string, extra: Record<string, unknown> = {}): AccountEventMessage =>
    ({ type: "a2a.approval", seq, at: 1, taskId, ownerAccountId: "acct-1", approvals: [{ kind: "mcp_tool", tool: "send_mail", serverId: "mail", level: "high", argsSummary: "secret args summary", reason: "external_send" }], ...extra } as AccountEventMessage)

  test("a2a.approval becomes an a2a_approval hint naming the task and owner with a count; the payload stays in main; every frame crosses, none is coalesced", async () => {
    const stream = new FakeStream()
    const notices: A2aApprovalNotice[] = []
    const t = setup([fakeBot("voxloom", "voxloom", stream)], [{ botId: "voxloom", generation: "g1" }], { onA2aApproval: (notice) => notices.push(notice) })
    t.service.reconcile()
    await waitFor(() => stream.opened.length === 1)
    stream.push(ready(), parked(6, "task-1"), parked(7, "task-2"), parked(8, "task-1"))
    await waitFor(() => t.hints.length === 3)
    expect(t.hints).toEqual([
      { botId: "voxloom", kind: "a2a_approval", ownerAccountId: "acct-1", taskId: "task-1", count: 1 },
      { botId: "voxloom", kind: "a2a_approval", ownerAccountId: "acct-1", taskId: "task-2", count: 1 },
      { botId: "voxloom", kind: "a2a_approval", ownerAccountId: "acct-1", taskId: "task-1", count: 1 },
    ])
    expect(JSON.stringify(t.hints)).not.toMatch(/send_mail|secret args|approvals|seq|serverId/u)
    expect(notices).toEqual([
      { botId: "voxloom", ownerAccountId: "acct-1", taskId: "task-1", count: 1 },
      { botId: "voxloom", ownerAccountId: "acct-1", taskId: "task-2", count: 1 },
      { botId: "voxloom", ownerAccountId: "acct-1", taskId: "task-1", count: 1 },
    ])
    for (const hint of t.hints) expect(parseAccountHint(hint)).toEqual(hint)
    t.service.stop()
  })

  test("a frame without its task, owner or approvals tells the page nothing", async () => {
    const stream = new FakeStream()
    const notices: A2aApprovalNotice[] = []
    const t = setup([fakeBot("voxloom", "voxloom", stream)], [{ botId: "voxloom", generation: "g1" }], { onA2aApproval: (notice) => notices.push(notice) })
    t.service.reconcile()
    await waitFor(() => stream.opened.length === 1)
    stream.push(ready(), parked(6, "bad id!"), parked(7, "task-1", { ownerAccountId: 4 }), parked(8, "task-1", { approvals: [] }), parked(9, "task-1", { approvals: "many" }), parked(10, "task-ok"))
    await waitFor(() => t.hints.length === 1)
    await sleep(10)
    expect(t.hints).toEqual([{ botId: "voxloom", kind: "a2a_approval", ownerAccountId: "acct-1", taskId: "task-ok", count: 1 }])
    expect(notices).toHaveLength(1)
    t.service.stop()
  })

  test("the a2a_approval hint's wire shape is exact and it reads no list by itself", () => {
    const hint = { botId: "voxloom", kind: "a2a_approval", ownerAccountId: "o", taskId: "t-1", count: 2 }
    expect(parseAccountHint(hint)).toEqual(hint as AccountHint)
    expect(parseAccountHint({ ...hint, approvals: [] })).toBeNull()
    expect(parseAccountHint({ botId: "voxloom", kind: "a2a_approval" })).toBeNull()
    expect(parseAccountHint({ ...hint, taskId: "../x" })).toBeNull()
    expect(parseAccountHint({ ...hint, count: 0 })).toBeNull()
    expect(parseAccountHint({ ...hint, count: 1.5 })).toBeNull()
    expect(parseAccountHint({ ...hint, count: "2" })).toBeNull()
    expect(readsForHint(hint as AccountHint, "voxloom")).toEqual({ agents: false, models: false, changes: false, watches: false })
  })
})
