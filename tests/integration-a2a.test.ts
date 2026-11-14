// An A2A bot against VoxLoom's REAL inbound A2A server (A2aInboundServer on a Bun.serve listener, a scripted model behind
// a published Agent), imported from the sibling checkout's own test fixture without modifying it. The app side is the
// real thing too: the bots service, the key store (with a fake safeStorage, since Electron is not present), the
// registry, run streams, the handlers and the SDK's A2A backend over real HTTP. Skipped when the sibling is missing.
import { afterAll, afterEach, describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createCore, type Core } from "../src/main/core.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { memorySettingsIo } from "../src/main/settings.ts"
import type { RunSink } from "../src/main/runs.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { AgentView, BotView, Result, RunStreamMessage, RunViewModel } from "../src/shared/model.ts"
import { chatReducer, emptyChat, type ChatState } from "../src/renderer/state/chat.ts"
import { fakeSafeStorage } from "./fakes.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"

afterAll(cleanup)

const sibling = join(import.meta.dir, "..", "..", "voxloom")
const fixturePath = join(sibling, "tests", "helpers", "a2a-inbound-fixture.ts")
const available = existsSync(fixturePath) && existsSync(join(sibling, "node_modules"))
const suite = available ? describe : describe.skip

interface Fixture { agentUrl: string; seenInput: Record<string, string>; hold: Set<string> }
const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const SINK = (): { sink: RunSink; messages: RunStreamMessage[] } => { const messages: RunStreamMessage[] = []; return { messages, sink: { send: (_c, m) => { messages.push(m); return true } } } }

async function setup(key: string | undefined) {
  const module = await import(fixturePath) as { inboundFixture(cleanups: unknown[]): Promise<Fixture>; FINAL: string }
  const fixture = await module.inboundFixture(cleanups)
  const clip = { text: "" }
  const dir = tempDir()
  const keyStore = new BotKeyStore(join(dir, "bot-keys.json"), fakeSafeStorage())
  const core: Core = createCore({ sidecar: { binSetting: undefined, dataDir: undefined, env: {} }, appVersion: "t", openExternal: () => undefined, settingsIo: memorySettingsIo(), keyStore, clipboard: { readText: async () => clip.text } })
  const call = (channel: keyof Core["handlers"], payload?: unknown, surface: "main" | "quick" = "main", sink: RunSink = { send: () => true }) => core.handlers[channel](payload, { sink, surface })
  const added = await call(CHANNELS.botsAdd, { name: "VoxLoom A2A", agentUrl: fixture.agentUrl, ...(key === undefined ? {} : { key }) }) as Result<BotView>
  if (!added.ok) throw new Error(`add failed: ${added.error.message}`)
  return { fixture, final: module.FINAL, core, call, botId: added.value.id, clip, keyFile: join(dir, "bot-keys.json") }
}

async function agentOf(call: Awaited<ReturnType<typeof setup>>["call"], botId: string): Promise<AgentView> {
  const agents = await call(CHANNELS.agentsList, { botId }) as Result<AgentView[]>
  if (!agents.ok) throw new Error(agents.error.message)
  expect(agents.value).toHaveLength(1)
  return agents.value[0]!
}

async function runToEnd(t: Awaited<ReturnType<typeof setup>>, agent: AgentView, input: string, conversation: string, surface: "main" | "quick" = "main", attachClipboard = false): Promise<{ chat: ChatState; run: RunViewModel; messages: RunStreamMessage[] }> {
  const { sink, messages } = SINK()
  const started = await t.call(CHANNELS.runsStart, { botId: t.botId, agent: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, input, conversation, ...(attachClipboard ? { attachClipboard: true } : {}) }, surface, sink) as Result<RunViewModel>
  if (!started.ok) throw new Error(`start failed: ${started.error.message}`)
  await t.call(CHANNELS.runsAttach, { botId: t.botId, runId: started.value.runId }, surface, sink)
  await waitFor(() => messages.some((message) => message.type === "end"), 30_000, "run end")
  let chat = chatReducer(chatReducer(emptyChat, { type: "sending", key: "k", input }), { type: "started", key: "k", run: started.value })
  for (const message of messages) chat = message.type === "event" ? chatReducer(chat, { type: "event", runId: started.value.runId, event: message.event }) : chatReducer(chat, { type: "end", runId: started.value.runId, run: message.run, error: message.error })
  return { chat, run: started.value, messages }
}

suite("an A2A bot against VoxLoom's real inbound A2A server", () => {
  test("card test, then a run to completion with the answer text, over real HTTP with the stored key", async () => {
    const t = await setup("vlu_token-a")
    expect(readFileSync(t.keyFile, "utf8")).not.toContain("vlu_token-a")
    const tested = await t.call(CHANNELS.botsTest, { botId: t.botId }) as Result<unknown>
    expect(tested).toEqual({ ok: true, value: { ok: true, name: "Assistant", description: "Helps with tasks", streaming: true, keyVerified: true } })
    const raw = await t.call(CHANNELS.botsTest, { agentUrl: t.fixture.agentUrl, key: "vlu_token-a" })
    expect(raw).toMatchObject({ ok: true, value: { ok: true, name: "Assistant" } })

    const bots = await t.call(CHANNELS.botsList) as Result<BotView[]>
    const described = (bots as { value: BotView[] }).value.find((bot) => bot.id === t.botId)!
    expect(described).toMatchObject({ kind: "a2a", hasKey: true, capabilities: { conversations: false, approvals: false, streaming: false, taskGrouping: true } })

    const agent = await agentOf(t.call, t.botId)
    expect(agent).toMatchObject({ name: "Assistant", callable: true })
    const { chat } = await runToEnd(t, agent, "MARK-2 hello", "chat-it-1")
    const turn = chat.turns[0]!
    expect(turn.status).toBe("completed")
    expect(JSON.stringify(turn.answer.blocks.map((block) => block.text))).toContain(t.final)
    expect(turn.answer.pending).toEqual([]) // whole messages only: nothing streamed token by token

    // The honest answers for what this peer cannot do.
    expect(await t.call(CHANNELS.conversationsList, { botId: t.botId })).toMatchObject({ ok: false, error: { code: "unsupported" } })
    expect(await t.call(CHANNELS.runsApprove, { botId: t.botId, runId: "x", approvalId: "y", expectedRevision: 0, decision: "approve" })).toMatchObject({ ok: false, error: { code: "unsupported" } })
    // conversationRuns works through ListTasks (task grouping): the run we just made is in it, when the server lists it.
    const history = await t.call(CHANNELS.conversationsRuns, { botId: t.botId, conversationId: "chat-it-1" }) as Result<Array<{ input: string }>>
    expect(history).toMatchObject({ ok: true, value: [{ input: "MARK-2 hello" }] })
  }, 90_000)

  test("a wrong key surfaces as unauthorized, a key with no grant as not_granted, and no key at all as unauthorized", async () => {
    // One fixture per process (VoxLoom allows a single in-process Runtime), so the bots take turns on it.
    const t = await setup("vlu_token-a")
    await t.call(CHANNELS.botsRemove, { botId: t.botId })
    const withKey = async (key: string | undefined): Promise<{ botId: string; agent: AgentView }> => {
      const added = await t.call(CHANNELS.botsAdd, { name: "peer", agentUrl: t.fixture.agentUrl, ...(key === undefined ? {} : { key }) }) as Result<BotView>
      if (!added.ok) throw new Error(added.error.message)
      return { botId: added.value.id, agent: await agentOf(t.call, added.value.id) }
    }
    const start = (bot: { botId: string; agent: AgentView }) => t.call(CHANNELS.runsStart, { botId: bot.botId, agent: { ownerAccountId: bot.agent.ownerAccountId, agentId: bot.agent.agentId }, input: "MARK-2 hi", conversation: "c1" })

    // Wrong key. The card is public on VoxLoom's server, so reading it alone would say "ok": the key check is what catches it.
    const wrong = await withKey("vlu_wrong-key-0000")
    expect(await t.call(CHANNELS.botsTest, { botId: wrong.botId })).toMatchObject({ ok: true, value: { ok: false, code: "unauthorized", message: expect.stringContaining("refused this key") } })
    expect(await t.call(CHANNELS.botsTest, { agentUrl: t.fixture.agentUrl, key: "vlu_wrong-key-0000" })).toMatchObject({ ok: true, value: { ok: false, code: "unauthorized" } })
    const refused = await start(wrong)
    expect(refused).toMatchObject({ ok: false, error: { code: "unauthorized" } })
    expect(JSON.stringify(refused)).not.toContain("vlu_wrong-key-0000")
    const listed = await t.call(CHANNELS.botsList) as Result<BotView[]>
    expect(JSON.stringify(listed)).not.toContain("vlu_wrong-key-0000")
    await t.call(CHANNELS.botsRemove, { botId: wrong.botId })

    // No key: the public card reads fine and the test says it cannot know; the first request that needs a key fails honestly.
    const none = await withKey(undefined)
    expect(await t.call(CHANNELS.botsTest, { botId: none.botId })).toMatchObject({ ok: true, value: { ok: true, keyVerified: false } })
    expect(await start(none)).toMatchObject({ ok: false, error: { code: "unauthorized" } })
    await t.call(CHANNELS.botsRemove, { botId: none.botId })

    // A valid key that is granted no Agent.
    const ungranted = await withKey("vlu_token-none")
    expect(await start(ungranted)).toMatchObject({ ok: false, error: { code: "not_granted" } })
    expect(await t.call(CHANNELS.botsTest, { botId: ungranted.botId })).toMatchObject({ ok: true, value: { ok: false, code: "not_granted" } })
  }, 90_000)

  test("a question card works: the run waits for input, the reply continues it to completion", async () => {
    const t = await setup("vlu_token-a")
    const agent = await agentOf(t.call, t.botId)
    const { sink, messages } = SINK()
    const started = await t.call(CHANNELS.runsStart, { botId: t.botId, agent: { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }, input: "MARK-4 need a project", conversation: "chat-q" }, "main", sink) as Result<RunViewModel>
    expect(started.ok).toBe(true)
    const runId = (started as { value: RunViewModel }).value.runId
    await t.call(CHANNELS.runsAttach, { botId: t.botId, runId }, "main", sink)
    await waitFor(() => messages.some((m) => m.type === "event" && (m.event.event as { kind: string }).kind === "question"), 30_000, "question")
    const waiting = await waitForView(t, runId, (view) => view.status === "waiting_for_input")
    expect(waiting.question).toBe("Which project?")
    const replied = await t.call(CHANNELS.runsReply, { botId: t.botId, runId, expectedRevision: waiting.revision, message: "Apollo" }) as Result<RunViewModel>
    expect(replied.ok).toBe(true)
    // the first stream ended at the question; a second attach follows the continuation
    const second = SINK()
    await t.call(CHANNELS.runsAttach, { botId: t.botId, runId }, "main", second.sink)
    await waitFor(() => second.messages.some((m) => m.type === "end"), 30_000, "completion")
    const final = await t.call(CHANNELS.runsGet, { botId: t.botId, runId }) as Result<RunViewModel>
    expect(final).toMatchObject({ ok: true, value: { status: "completed", resultText: t.final } })
  }, 90_000)

  test("clipboard context reaches the peer as text rendered by the SDK; the page-facing answer carries no clipboard text", async () => {
    const t = await setup("vlu_token-a")
    t.clip.text = "CLIPBOARD-CONTENT-QX7"
    const agent = await agentOf(t.call, t.botId)
    const { chat, messages } = await runToEnd(t, agent, "MARK-7 summarise this", "qa-clip", "quick", true)
    expect(chat.turns[0]!.status).toBe("completed")
    const seen = t.fixture.seenInput["MARK-7"] ?? ""
    expect(seen).toContain("CLIPBOARD-CONTENT-QX7")
    expect(seen).toContain("clipboard")
    expect(JSON.stringify(messages)).not.toContain("CLIPBOARD-CONTENT-QX7")
  }, 90_000)
})

async function waitForView(t: Awaited<ReturnType<typeof setup>>, runId: string, pick: (view: RunViewModel) => boolean): Promise<RunViewModel> {
  let last: RunViewModel | null = null
  await waitFor(() => { void t.call(CHANNELS.runsGet, { botId: t.botId, runId }).then((r) => { if (r.ok) last = r.value as RunViewModel }); return last !== null && pick(last) }, 20_000, "run view")
  return last!
}
