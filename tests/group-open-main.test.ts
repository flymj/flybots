// Free conversation, @all and Stop in the main process: the validators and surface tables, the handler, the service against the scripted engines
// (stop routed like a post: home, a copy, queued while the home is away; the capability as a boolean; update and create with open/unbounded).
import { describe, expect, test } from "bun:test"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { GroupsService } from "../src/main/groups.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { Runs } from "../src/main/runs.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { BundleService } from "../src/main/bundles.ts"
import { NO_OPEN_ROUTING, type GroupStreamView } from "../src/shared/groups.ts"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers } from "../src/shared/ipc.ts"
import { setup as linkSetup } from "./fake-links.ts"
import { FakeBot, FakeGroupsBackend, groupIdOf, OWNER, secureDeps } from "./fakes.ts"
import { EVENT_GROUP } from "../src/shared/ipc.ts"
import { waitFor } from "./helpers.ts"

const G = groupIdOf(1)
const A1 = { ownerAccountId: OWNER, agentId: "a1" }
const A2 = { ownerAccountId: OWNER, agentId: "a2" }
const reject = (channel: keyof typeof parsers, payload: unknown): void => { expect(() => parsers[channel](payload)).toThrow(IpcValidationError) }

describe("validators and surfaces", () => {
  test("groups.stop names a bot and a group, nothing else, and is the chat window's only", () => {
    expect(parsers[CHANNELS.groupsStop]({ botId: "voxloom", groupId: G })).toEqual({ botId: "voxloom", groupId: G })
    reject(CHANNELS.groupsStop, { botId: "voxloom", groupId: "short" })
    reject(CHANNELS.groupsStop, { botId: "voxloom" })
    reject(CHANNELS.groupsStop, { botId: "voxloom", groupId: G, force: true })
    reject(CHANNELS.groupsStop, undefined)
    expect(CHANNEL_SURFACES[CHANNELS.groupsStop]).toEqual(["main"])
    expect(CHANNELS.groupsStop).toBe("flybots:groups.stop")
  })

  test("routing accepts open, and unbounded only with open (true or false); facilitator stays with facilitator", () => {
    const create = (routing: unknown) => parsers[CHANNELS.groupsCreate]({ botId: "voxloom", name: "Crew", agents: [A1], routing })
    expect(create({ policy: "open" })).toMatchObject({ routing: { policy: "open" } })
    expect(create({ policy: "open", unbounded: true })).toMatchObject({ routing: { policy: "open", unbounded: true } })
    expect(create({ policy: "open", unbounded: false })).toMatchObject({ routing: { policy: "open" } })
    expect((create({ policy: "open", unbounded: false }) as { routing: object }).routing).not.toHaveProperty("unbounded")
    expect(() => create({ policy: "mention_only", unbounded: true })).toThrow(IpcValidationError)
    expect(() => create({ policy: "single", unbounded: true })).toThrow(IpcValidationError)
    expect(() => create({ policy: "open", unbounded: "yes" })).toThrow(IpcValidationError)
    expect(() => create({ policy: "open", facilitator: A1 })).toThrow(IpcValidationError)
    expect(() => create({ policy: "open", extra: 1 })).toThrow(IpcValidationError)
    expect(create({ policy: "mention_only", unbounded: false })).toMatchObject({ routing: { policy: "mention_only" } })
    expect(parsers[CHANNELS.groupsUpdate]({ botId: "voxloom", groupId: G, routing: { policy: "open", unbounded: true } })).toMatchObject({ routing: { policy: "open", unbounded: true } })
  })
})

function single() {
  const backend = new FakeGroupsBackend()
  const registry = new BackendRegistry([new FakeBot("voxloom", backend)])
  const groups = new GroupsService({ registry, ownAccount: () => OWNER, engines: () => [{ botId: "voxloom", generation: "g1" }], backoffMs: () => 5, historyTimeoutMs: 2_000 })
  return { backend, registry, groups }
}

describe("the service on one engine", () => {
  test("the capability reaches the page as a boolean only, and the floor with it", async () => {
    const { groups, backend } = single()
    const created = await groups.create("voxloom", { name: "Crew", agents: [A1, A2] })
    expect(created.openRouting).toBe(true)
    expect(created.floor).toBe("quiet")
    expect(JSON.stringify(created)).not.toMatch(/groupOpenRouting|engineId|origin|"version"|token/u)
    backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, groupOpenRouting: false } }
    expect((await groups.get("voxloom", created.groupId)).openRouting).toBe(false)
    expect((await groups.get("voxloom", created.groupId)).floor).toBe("quiet")
  })

  test("update saves open and unbounded and answers the projected routing", async () => {
    const { groups, backend } = single()
    const created = await groups.create("voxloom", { name: "Crew", agents: [A1, A2] })
    const on = await groups.update("voxloom", created.groupId, { routing: { policy: "open" } })
    expect(on.routing).toEqual({ policy: "open" })
    const free = await groups.update("voxloom", created.groupId, { routing: { policy: "open", unbounded: true } })
    expect(free.routing).toEqual({ policy: "open", unbounded: true })
    expect(backend.groups.get(created.groupId)!.routing).toEqual({ policy: "open", unbounded: true })
    const off = await groups.update("voxloom", created.groupId, { routing: { policy: "mention_only" } })
    expect(off.routing).toEqual({ policy: "mention_only" })
    // The settings change is in the log with its routing, so the page's notice and state follow it.
    const log = (await groups.history("voxloom", created.groupId, {})).events
    expect(log.filter((event) => event.type === "settings.changed").map((event) => (event as { routing?: unknown }).routing)).toEqual([{ policy: "open" }, { policy: "open", unbounded: true }, { policy: "mention_only" }])
  })

  test("create with free conversation works with one Agent too", async () => {
    const { groups } = single()
    const created = await groups.create("voxloom", { name: "Solo", agents: [A1], routing: { policy: "open", unbounded: true } })
    expect(created.routing).toEqual({ policy: "open", unbounded: true })
  })

  test("an engine without the capability is refused in the app's words before it is asked, for create, update and stop", async () => {
    const { groups, backend } = single()
    const created = await groups.create("voxloom", { name: "Crew", agents: [A1, A2] })
    backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, groupOpenRouting: false } }
    const before = backend.calls.length
    await expect(groups.update("voxloom", created.groupId, { routing: { policy: "open" } })).rejects.toMatchObject({ code: "unsupported", message: NO_OPEN_ROUTING })
    await expect(groups.create("voxloom", { name: "Two", agents: [A1], routing: { policy: "open" } })).rejects.toMatchObject({ code: "unsupported", message: NO_OPEN_ROUTING })
    await expect(groups.stopConversation("voxloom", created.groupId)).rejects.toMatchObject({ code: "unsupported", message: NO_OPEN_ROUTING })
    expect(backend.calls.slice(before)).not.toContain("updateGroup")
    expect(backend.calls.slice(before)).not.toContain("createGroup")
    expect(backend.stops).toEqual([])
    // The other routings are untouched by the check.
    expect((await groups.update("voxloom", created.groupId, { routing: { policy: "mention_only" } })).routing.policy).toBe("mention_only")
    expect(NO_OPEN_ROUTING).toContain("voxloom update")
    expect(NO_OPEN_ROUTING).not.toMatch(/^voxloom /u)
  })

  test("the engine's own refusal (for instance no Agent for open) keeps its code", async () => {
    const { groups, backend } = single()
    const created = await groups.create("voxloom", { name: "Crew", agents: [A1] })
    backend.failures.updateGroup = [new AgentApiError("invalid_request", "A free conversation needs an Agent.", 400, "open_needs_agent")]
    await expect(groups.update("voxloom", created.groupId, { routing: { policy: "open" } })).rejects.toMatchObject({ code: "invalid_request", message: "A free conversation needs an Agent." })
  })

  test("Stop goes to the engine, cancels what runs, and answers {stopped, floor, pending}; a quiet room answers stopped:false", async () => {
    const { groups, backend } = single()
    const created = await groups.create("voxloom", { name: "Crew", agents: [A1, A2], routing: { policy: "open" } })
    await groups.post("voxloom", created.groupId, { eventId: "evt-00000001", text: "what do you think?", mentions: [] })
    expect((await groups.get("voxloom", created.groupId)).floor).toBe("running")
    expect(await groups.stopConversation("voxloom", created.groupId)).toEqual({ stopped: true, floor: "quiet", pending: false })
    expect(backend.stops).toEqual([created.groupId])
    const log = (await groups.history("voxloom", created.groupId, {})).events
    expect(log.map((event) => event.type).slice(-3)).toEqual(["turn.granted", "floor.stopped", "turn.ended"])
    expect(log.find((event) => event.type === "floor.stopped")).toMatchObject({ author: { kind: "you" } })
    expect(await groups.stopConversation("voxloom", created.groupId)).toEqual({ stopped: false, floor: "quiet", pending: false })
  })

  test("the page's stream receives the stop, the cancellation and the grants of a free conversation, in order", async () => {
    const { groups, backend } = single()
    const received: GroupStreamView[] = []
    const sink = { send: (channel: string, message: GroupStreamView) => { if (channel === EVENT_GROUP) received.push(message); return true } }
    const created = await groups.create("voxloom", { name: "Crew", agents: [A1, A2, ], routing: { policy: "open" } })
    await groups.openGroup("voxloom", created.groupId, sink)
    await groups.post("voxloom", created.groupId, { eventId: "evt-00000002", text: "hello all", mentions: [] })
    await groups.stopConversation("voxloom", created.groupId)
    await waitFor(() => received.some((m) => m.type === "event" && m.event.type === "floor.stopped"), 3_000, "the stop on the stream")
    const types = received.flatMap((m) => (m.type === "event" ? [m.event.type === "turn.granted" ? `granted:${m.event.reason}` : m.event.type] : []))
    expect(types.slice(-4)).toEqual(["message.posted", "granted:routing.open", "floor.stopped", "turn.ended"])
    expect(backend.stops).toHaveLength(1)
    groups.stop()
  })

  test("the handler: validated, projected, and the chat window's only", async () => {
    const { groups, registry, backend } = single()
    const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: "/nonexistent/voxloom-test", remoteHost: null, retry: async () => undefined } as never
    const keys = { login: "ok", current: () => ({ account: { accountId: OWNER } }) } as never
    const store = new SettingsStore(memorySettingsIo())
    const runs = new Runs(registry)
    const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
    const bots = new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } })
    const settings = new SettingsService({ store, keys: keyStore, desktop: noDesktop })
    const bundles = new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } })
    const handlers = createHandlers({ ...secureDeps(registry), sidecar, keys, registry, runs, bots, bundles, settings, store, groups, clipboard: { readText: async () => "" }, appVersion: "0.0.0", openExternal: () => undefined })
    const sink = { send: () => true }
    const call = (payload: unknown, surface: "main" | "quick" | "secure" = "main") => handlers[CHANNELS.groupsStop](payload, { sink: sink as never, surface })
    const created = await groups.create("voxloom", { name: "Crew", agents: [A1, A2] })
    expect(await call({ botId: "voxloom", groupId: created.groupId })).toEqual({ ok: true, value: { stopped: false, floor: "quiet", pending: false } })
    expect(await call({ botId: "voxloom", groupId: "nope" })).toMatchObject({ ok: false, error: { code: "invalid_request" } })
    for (const surface of ["quick", "secure"] as const) expect(await call({ botId: "voxloom", groupId: created.groupId }, surface)).toEqual({ ok: false, error: { code: "not_granted", message: "This window may not do that." } })
    expect(backend.stops).toEqual([created.groupId])
  })

  test("@all: the text goes to the engine unchanged, with no expansion in the mentions; every Agent gets a turn", async () => {
    const { groups, backend } = single()
    const created = await groups.create("voxloom", { name: "Crew", agents: [A1, A2] })
    const result = await groups.post("voxloom", created.groupId, { eventId: "evt-00000003", text: "@all that's enough", mentions: [] })
    expect(backend.posts.at(-1)).toMatchObject({ text: "@all that's enough" })
    expect(backend.posts.at(-1)).not.toHaveProperty("mentions")
    expect(result.event).toMatchObject({ type: "message.posted", mentions: [] })
    const log = (await groups.history("voxloom", created.groupId, {})).events
    expect(log.filter((event) => event.type === "turn.granted").map((event) => (event as { reason: string }).reason)).toEqual(["mention", "mention"])
  })
})

describe("Stop routed like a post (home, a copy, a home that is away)", () => {
  async function twoMachines() {
    const s = linkSetup({ servers: 1 })
    const a1 = s.local.addAgent("a1", "Alpha")
    const b1 = s.servers[0]!.addAgent("b1", "Beta")
    await s.links.sync()
    const group = await s.groups.create("voxloom", { name: "Crew", agents: [a1, b1] })
    return { s, group, id: group.groupId }
  }

  test("through the home when it is connected: the home answers for itself", async () => {
    const { s, id } = await twoMachines()
    expect(await s.groups.stopConversation("voxloom", id)).toEqual({ stopped: false, floor: "quiet", pending: false })
    expect(s.local.stops).toEqual([id])
    expect(s.servers[0]!.stops).toEqual([])
  })

  test("the hint of the page does not decide: it goes where the group is read, the home", async () => {
    const { s, id } = await twoMachines()
    await s.groups.stopConversation("srv-1", id)
    expect(s.local.stops).toEqual([id])
    expect(s.servers[0]!.stops).toEqual([])
  })

  test("through a copy when the home is not connected: it is handed to the home, said as pending, and it does not need the home to be up", async () => {
    const { s, id } = await twoMachines()
    s.up.set("voxloom", false)
    s.world.away.add(s.local.engineId)
    await s.groups.list()
    expect(await s.groups.stopConversation("voxloom", id)).toEqual({ stopped: true, floor: "running", pending: true })
    expect(s.servers[0]!.stops).toEqual([id])
    expect(s.local.stops).toEqual([])
    s.up.set("voxloom", true)
    s.world.away.delete(s.local.engineId)
  })

  test("the capability the page sees is the home's: a new copy of an old home is not offered it", async () => {
    const { s, id } = await twoMachines()
    expect((await s.groups.get("voxloom", id)).openRouting).toBe(true)
    // Read through the copy while the home answers: both must have it.
    s.up.set("voxloom", false)
    s.world.away.add(s.local.engineId)
    await s.groups.list()
    expect((await s.groups.get("srv-1", id)).openRouting).toBe(true)
    s.up.set("voxloom", true)
    s.world.away.delete(s.local.engineId)
    s.local.openRoutingCapability = false
    s.servers[0]!.openRoutingCapability = true
    await s.groups.list()
    expect((await s.groups.get("voxloom", id)).openRouting).toBe(false)
    // A copy that is new while its home (connected) is old: the home decides.
    s.up.set("voxloom", false)
    await s.groups.list()
    s.up.set("voxloom", true)
    s.servers[0]!.openRoutingCapability = false
    expect((await s.groups.get("voxloom", id)).openRouting).toBe(false)
  })

  test("a change to open goes to the home (a copy cannot take it) and an old home is refused in words", async () => {
    const { s, id } = await twoMachines()
    const updated = await s.groups.update("srv-1", id, { routing: { policy: "open", unbounded: true } })
    expect(updated.routing).toEqual({ policy: "open", unbounded: true })
    expect(s.local.log).toContain('update:{"policy":"open","unbounded":true}')
    expect(s.servers[0]!.log.some((line) => line.startsWith("update:"))).toBe(false)
    s.local.openRoutingCapability = false
    await expect(s.groups.update("srv-1", id, { routing: { policy: "open" } })).rejects.toMatchObject({ code: "unsupported" })
  })
})
