// The group chat IPC surface: validators, which window is served which channel, and the handlers over a fake engine.
import { describe, expect, test } from "bun:test"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { GroupsService } from "../src/main/groups.ts"
import { BundleService } from "../src/main/bundles.ts"
import { Runs } from "../src/main/runs.ts"
import { GROUP_LIMITS, parseGroupStreamView, type GroupStreamView } from "../src/shared/groups.ts"
import { CHANNELS, CHANNEL_SURFACES, EVENT_GROUP, EVENT_SURFACES, IpcValidationError, parsers } from "../src/shared/ipc.ts"
import { waitFor } from "./helpers.ts"
import { FakeGroupsBackend, FakeBot, groupIdOf, OWNER, secureDeps } from "./fakes.ts"

const G = groupIdOf(1)
const A1 = { ownerAccountId: OWNER, agentId: "a1" }
const A2 = { ownerAccountId: OWNER, agentId: "a2" }
const reject = (channel: keyof typeof parsers, payload: unknown): void => { expect(() => parsers[channel](payload)).toThrow(IpcValidationError) }
const GROUP_CHANNELS = [CHANNELS.groupsList, CHANNELS.groupsGet, CHANNELS.groupsCreate, CHANNELS.groupsUpdate, CHANNELS.groupsDelete, CHANNELS.groupsMembersAdd, CHANNELS.groupsMembersRemove, CHANNELS.groupsPost, CHANNELS.groupsHistory, CHANNELS.groupsRead, CHANNELS.groupsOpen, CHANNELS.groupsClose]

describe("group channels: lists per window", () => {
  test("every group channel is served to the chat window only; the quick-ask and secure windows get none, nor the event", () => {
    for (const channel of GROUP_CHANNELS) expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
    expect(EVENT_SURFACES[EVENT_GROUP]).toEqual(["main"])
    expect(GROUP_CHANNELS).toHaveLength(12)
  })
})

describe("group validators", () => {
  test("accept the documented shapes and trim the name", () => {
    expect(parsers[CHANNELS.groupsList](undefined)).toBeUndefined()
    expect(parsers[CHANNELS.groupsCreate]({ botId: "voxloom", name: "  Crew ", agents: [A1] })).toEqual({ botId: "voxloom", name: "Crew", agents: [A1] })
    expect(parsers[CHANNELS.groupsCreate]({ botId: "voxloom", name: "Crew", agents: [A1, A2], routing: { policy: "facilitator", facilitator: A2 } })).toMatchObject({ routing: { policy: "facilitator", facilitator: A2 } })
    expect(parsers[CHANNELS.groupsPost]({ botId: "voxloom", groupId: G, eventId: "evt-12345678", text: "hi\nthere\t!", mentions: [A1] })).toMatchObject({ text: "hi\nthere\t!", mentions: [A1] })
    expect(parsers[CHANNELS.groupsHistory]({ botId: "voxloom", groupId: G, before: 40, limit: GROUP_LIMITS.page })).toEqual({ botId: "voxloom", groupId: G, before: 40, limit: GROUP_LIMITS.page })
    expect(parsers[CHANNELS.groupsOpen]({ botId: "voxloom", groupId: G, after: 0 })).toEqual({ botId: "voxloom", groupId: G, after: 0 })
    expect(parsers[CHANNELS.groupsUpdate]({ botId: "voxloom", groupId: G, name: "New" })).toEqual({ botId: "voxloom", groupId: G, name: "New" })
  })

  test("reject ids outside the engine's alphabet and length, unknown fields and the wrong types", () => {
    reject(CHANNELS.groupsGet, { botId: "voxloom", groupId: "short" })
    reject(CHANNELS.groupsGet, { botId: "voxloom", groupId: `${G}x` })
    reject(CHANNELS.groupsGet, { botId: "voxloom", groupId: "../../etc/passwd/xxxxxxxx" })
    reject(CHANNELS.groupsGet, { botId: "voxloom", groupId: G, extra: 1 })
    reject(CHANNELS.groupsList, { botId: "voxloom" })
    reject(CHANNELS.groupsDelete, { botId: 1, groupId: G })
  })

  test("create: a one-line name of 1 to 120 characters, 1 to 16 distinct Agents, a routing that is consistent", () => {
    const base = { botId: "voxloom", name: "Crew", agents: [A1] }
    reject(CHANNELS.groupsCreate, { ...base, name: "" })
    reject(CHANNELS.groupsCreate, { ...base, name: "   " })
    reject(CHANNELS.groupsCreate, { ...base, name: "a\nb" })
    reject(CHANNELS.groupsCreate, { ...base, name: "x".repeat(GROUP_LIMITS.name + 1) })
    // A group with friends only starts without any Agent.
    expect(parsers[CHANNELS.groupsCreate]({ ...base, agents: [] })).toMatchObject({ agents: [] })
    reject(CHANNELS.groupsCreate, { ...base, agents: [A1, A1] })
    reject(CHANNELS.groupsCreate, { ...base, agents: Array.from({ length: 17 }, (_, i) => ({ ownerAccountId: OWNER, agentId: `a${i}` })) })
    reject(CHANNELS.groupsCreate, { ...base, agents: [{ ownerAccountId: OWNER }] })
    reject(CHANNELS.groupsCreate, { ...base, agents: [{ ownerAccountId: OWNER, agentId: "a b" }] })
    reject(CHANNELS.groupsCreate, { ...base, routing: { policy: "everyone" } })
    reject(CHANNELS.groupsCreate, { ...base, routing: { policy: "facilitator" } })
    reject(CHANNELS.groupsCreate, { ...base, routing: { policy: "mention_only", facilitator: A1 } })
  })

  test("post: text is 1 to 16,000 characters with no control characters; event ids and mentions are bounded", () => {
    const base = { botId: "voxloom", groupId: G, eventId: "evt-12345678", text: "hi" }
    reject(CHANNELS.groupsPost, { ...base, text: "" })
    reject(CHANNELS.groupsPost, { ...base, text: "  \n " })
    reject(CHANNELS.groupsPost, { ...base, text: "x".repeat(GROUP_LIMITS.message + 1) })
    reject(CHANNELS.groupsPost, { ...base, text: "a\u0000b" })
    reject(CHANNELS.groupsPost, { ...base, text: "a\u001bb" })
    reject(CHANNELS.groupsPost, { ...base, text: "lone \ud800 surrogate" })
    reject(CHANNELS.groupsPost, { ...base, eventId: "short" })
    reject(CHANNELS.groupsPost, { ...base, eventId: "has space in it" })
    reject(CHANNELS.groupsPost, { ...base, mentions: Array.from({ length: 17 }, (_, i) => ({ ownerAccountId: OWNER, agentId: `a${i}` })) })
    reject(CHANNELS.groupsPost, { ...base, replyTo: "no" })
    expect(parsers[CHANNELS.groupsPost]({ ...base, text: "x".repeat(GROUP_LIMITS.message) }).text).toHaveLength(GROUP_LIMITS.message)
    expect(parsers[CHANNELS.groupsPost]({ ...base, mentions: [] }).mentions).toEqual([])
  })

  test("history, read and open take non-negative integers, and history takes after or before, not both", () => {
    const base = { botId: "voxloom", groupId: G }
    reject(CHANNELS.groupsHistory, { ...base, after: 1, before: 5 })
    reject(CHANNELS.groupsHistory, { ...base, before: -1 })
    reject(CHANNELS.groupsHistory, { ...base, after: 1.5 })
    reject(CHANNELS.groupsHistory, { ...base, limit: 0 })
    reject(CHANNELS.groupsHistory, { ...base, limit: GROUP_LIMITS.page + 1 })
    reject(CHANNELS.groupsRead, { ...base, seq: -3 })
    reject(CHANNELS.groupsRead, { ...base, seq: "3" })
    reject(CHANNELS.groupsOpen, { ...base, after: Number.MAX_SAFE_INTEGER + 2 })
    reject(CHANNELS.groupsUpdate, base)
    reject(CHANNELS.groupsMembersRemove, { ...base, agent: { agentId: "a1" } })
    reject(CHANNELS.groupsMembersAdd, { ...base, agents: [] })
  })

  test("the page-side guard of the event channel passes the projected shapes and drops everything else", () => {
    const state: GroupStreamView = { type: "state", botId: "voxloom", groupId: G, state: "live" }
    expect(parseGroupStreamView(state)).toEqual(state)
    const event = { type: "event", botId: "voxloom", groupId: G, event: { seq: 3, at: 1, eventId: "evt-12345678", type: "message.posted", author: { kind: "you" }, text: "hi", mentions: [] } }
    expect(parseGroupStreamView(event)).toMatchObject({ type: "event", event: { seq: 3 } })
    expect(parseGroupStreamView({ ...event, event: { ...event.event, seq: 0 } })).toBeNull()
    expect(parseGroupStreamView({ ...event, event: { ...event.event, type: "run.exploded" } })).toBeNull()
    expect(parseGroupStreamView({ ...event, groupId: "nope" })).toBeNull()
    expect(parseGroupStreamView({ type: "live", botId: "voxloom", groupId: G, frame: { type: "message.delta", agent: A1, grantSeq: 2, delta: "x" } })).not.toBeNull()
    expect(parseGroupStreamView({ type: "live", botId: "voxloom", groupId: G, frame: { type: "message.delta", agent: A1, grantSeq: 2 } })).toBeNull()
    expect(parseGroupStreamView({ type: "state", botId: "voxloom", groupId: G, state: "weird" })).toBeNull()
    expect(parseGroupStreamView({ type: "state", botId: "voxloom", groupId: G, state: "closed", closed: "deleted", token: "x" })).toEqual({ type: "state", botId: "voxloom", groupId: G, state: "closed", closed: "deleted" })
    expect(parseGroupStreamView(null)).toBeNull()
    expect(parseGroupStreamView("x")).toBeNull()
  })
})

function setup() {
  const backend = new FakeGroupsBackend()
  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: "/nonexistent/voxloom-test", remoteHost: null, retry: async () => undefined } as never
  const keys = { login: "ok", current: () => ({ account: { accountId: OWNER } }) } as never
  const store = new SettingsStore(memorySettingsIo())
  const runs = new Runs(registry)
  const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
  const bots = new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } })
  const settings = new SettingsService({ store, keys: keyStore, desktop: noDesktop })
  const bundles = new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } })
  const groups = new GroupsService({ registry, ownAccount: () => OWNER, engines: () => [{ botId: "voxloom", generation: "g1" }], backoffMs: () => 5 })
  const handlers = createHandlers({ ...secureDeps(registry), sidecar, keys, registry, runs, bots, bundles, settings, store, groups, clipboard: { readText: async () => "" }, appVersion: "0.0.0", openExternal: () => undefined })
  const received: GroupStreamView[] = []
  const sink = { send: (channel: string, message: unknown) => { if (channel === EVENT_GROUP) received.push(message as GroupStreamView); return true } }
  return { backend, handlers, groups, received, call: (channel: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" | "secure" = "main") => handlers[channel](payload, { sink: sink as never, surface }) }
}
const value = <T>(result: unknown): T => { const r = result as { ok: boolean; value?: T; error?: unknown }; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value as T }

describe("group handlers over a fake engine", () => {
  test("the quick-ask and secure windows are refused every group channel, and nothing reaches the engine", async () => {
    const { call, backend } = setup()
    for (const channel of GROUP_CHANNELS) {
      for (const surface of ["quick", "secure"] as const) {
        expect(await call(channel, { botId: "voxloom", groupId: G }, surface)).toEqual({ ok: false, error: { code: "not_granted", message: "This window may not do that." } })
      }
    }
    expect(backend.calls.filter((name) => /Group/u.test(name))).toEqual([])
  })

  test("create, list, post, history, read, update, add, remove and delete go through, projected, with the ids validated first", async () => {
    const { call } = setup()
    const created = value<{ groupId: string; members: unknown[] }>(await call(CHANNELS.groupsCreate, { botId: "voxloom", name: "Crew", agents: [A1] }))
    expect(created.groupId).toBe(G)
    expect(value<unknown[]>(await call(CHANNELS.groupsList))).toHaveLength(1)
    const posted = value<{ event: { seq: number; type: string }; replayed: boolean }>(await call(CHANNELS.groupsPost, { botId: "voxloom", groupId: G, eventId: "evt-12345678", text: "hello @Builder", mentions: [A1] }))
    expect(posted).toMatchObject({ replayed: false, event: { type: "message.posted" } })
    expect(value<{ events: unknown[] }>(await call(CHANNELS.groupsHistory, { botId: "voxloom", groupId: G, limit: 10 })).events.length).toBeGreaterThanOrEqual(3)
    expect(value<{ unread: number }>(await call(CHANNELS.groupsRead, { botId: "voxloom", groupId: G, seq: 100 })).unread).toBe(0)
    expect(value<{ name: string }>(await call(CHANNELS.groupsUpdate, { botId: "voxloom", groupId: G, name: "Renamed" })).name).toBe("Renamed")
    expect(value<{ agentCount: number }>(await call(CHANNELS.groupsMembersAdd, { botId: "voxloom", groupId: G, agents: [A2] })).agentCount).toBe(2)
    expect(value<{ agentCount: number }>(await call(CHANNELS.groupsMembersRemove, { botId: "voxloom", groupId: G, agent: A2 })).agentCount).toBe(1)
    expect(value(await call(CHANNELS.groupsDelete, { botId: "voxloom", groupId: G }))).toBeNull()
    expect(await call(CHANNELS.groupsGet, { botId: "voxloom", groupId: G })).toMatchObject({ ok: false, error: { code: "not_found" } })
    expect(await call(CHANNELS.groupsGet, { botId: "other", groupId: G })).toEqual({ ok: false, error: { code: "not_found", message: "No such bot." } })
    expect(await call(CHANNELS.groupsGet, { botId: "voxloom", groupId: "nope" })).toMatchObject({ ok: false, error: { code: "invalid_request" } })
  })

  test("an engine without groups answers unsupported in the app's words, with the update hint worded for the engine in use", async () => {
    const { call, backend } = setup()
    backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, groups: false } }
    const answer = await call(CHANNELS.groupsList) as { ok: false; error: { code: string; message: string } }
    expect(answer.ok).toBe(false)
    expect(answer.error.code).toBe("unsupported")
    // The sidecar of this test is neither bundled nor remote: a system VoxLoom, whose own command is named.
    expect(answer.error.message).toContain("voxloom update")
  })

  test("open sends this window the group's events on the event channel; close stops them; engine refusals keep their code", async () => {
    const { call, received, backend, groups } = setup()
    value(await call(CHANNELS.groupsCreate, { botId: "voxloom", name: "Crew", agents: [A1] }))
    value(await call(CHANNELS.groupsOpen, { botId: "voxloom", groupId: G }))
    await waitFor(() => received.some((m) => m.type === "event" && m.event.type === "member.joined"), 3_000, "the tail")
    value(await call(CHANNELS.groupsPost, { botId: "voxloom", groupId: G, eventId: "evt-12345679", text: "go @Builder", mentions: [] }))
    backend.agentSays(G, "a1", "On it")
    await waitFor(() => received.some((m) => m.type === "event" && m.event.type === "turn.ended"), 3_000, "the turn end")
    value(await call(CHANNELS.groupsClose, { botId: "voxloom", groupId: G }))
    expect(groups.open).toEqual([])
    // An Agent the signed-in account imported joins (SDK 1.4.26); one that belongs to someone else is refused before the engine is asked.
    backend.addAgent("imp", "Imported", { kind: "a2a" })
    const added = await call(CHANNELS.groupsMembersAdd, { botId: "voxloom", groupId: G, agents: [{ ownerAccountId: OWNER, agentId: "imp" }] }) as { ok: boolean; value?: { members: Array<{ kind: string; agentKind?: string }> } }
    expect(added.ok).toBe(true)
    expect(added.value?.members.some((member) => member.kind === "agent" && member.agentKind === "a2a")).toBe(true)
    const refused = await call(CHANNELS.groupsMembersAdd, { botId: "voxloom", groupId: G, agents: [{ ownerAccountId: "someone-else", agentId: "imp" }] }) as { ok: false; error: { code: string; message: string } }
    expect(refused).toMatchObject({ ok: false, error: { code: "not_granted" } })
  })
})
