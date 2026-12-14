import { expect, test } from "bun:test"
import type { AgentBackend, QcaOutboundDelivery, QcaOutboundReport, QcaOutboundReview, QcaOutboundTarget } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { collabGrants } from "../src/main/collab-grants.ts"
import type { BotKeyStore } from "../src/main/key-store.ts"
import { QcaOutboundWorker } from "../src/main/qca-outbound.ts"
import { SettingsStore, memorySettingsIo, type BotRecord } from "../src/main/settings.ts"
import { FakeBot } from "./fakes.ts"
import type { QcaShellService } from "../src/main/qca-shell.ts"

test("workspace discovery without enrolled bots, separate owner grants and artifact delivery", async () => {
  const store = new SettingsStore(memorySettingsIo())
  const grants = collabGrants(store)
  grants.remember()
  let target: QcaOutboundTarget | undefined
  let generation = 1
  const operations = ["catalog", "download", "catalog", "catalog"]
  const reports: QcaOutboundReport[] = []
  const decisions: boolean[] = []
  let approved: QcaOutboundReview | undefined
  let prompts = 0
  const backend = {
    meta: async () => ({ capabilities: { qcaOutbound: true } }),
    registerQcaOutbound: async (row: QcaOutboundTarget) => { target = row },
    reviewQcaOutbound: async () => {
      const i = decisions.length
      if (!target || approved || !operations[i]) return []
      approved = { target, deliveryId: `del${i}`, digest: "digest", callId: `call${i}`, callerAgentId: i === 2 ? "other" : "lead", operation: "start",
        message: JSON.stringify({ op: operations[i], sessionId: "sess_one", fileId: "file_one" }) }
      return [approved]
    },
    decideQcaOutbound: async ({ approve }: { approve: boolean }) => {
      decisions.push(approve)
      if (!approve) approved = undefined
      if (decisions.length === 3) generation++
    },
    claimQcaOutbound: async () => {
      if (!approved || approved.deliveryId !== `del${decisions.length - 1}` || !decisions.at(-1)) return null
      const row = approved
      approved = undefined
      return { ...row, leaseId: "lease", sessionId: null }
    },
    uploadFile: async () => ({ uploadId: "upload-one" }),
    reportQcaOutbound: async (row: QcaOutboundReport) => { reports.push(row) },
  }
  const workspace = {
    credentialState: async ({ region }: { region: string }) => ({ state: region === "cn" ? "connected" : "missing" }),
    workspaceGeneration: () => generation,
    workspaceGrant: (_region: string, caller: string) => `${caller}-${generation}`,
    catalog: async () => ({ bots: [], environments: [], identities: [] }),
    workspaceSession: (_region: string, _id: string, caller: string) => caller === "lead",
    workspaceDownload: async () => ({ name: "test.txt", bytes: new Uint8Array([65]) }),
  } as unknown as QcaShellService
  const registry = new BackendRegistry([new FakeBot("voxloom", backend as never)])
  const worker = new QcaOutboundWorker({ registry, workspace, grants, store, keys: {} as BotKeyStore, ready: () => true, confirm: async () => ++prompts === 1 })
  worker.start()
  try {
    for (let i = 0; i < 200 && decisions.length < 4; i++) await Bun.sleep(50)
    expect(target?.agentId).toBe("qca_workspace_cn")
    expect(target?.description).toContain("create_session")
    expect(decisions).toEqual([true, true, false, false])
    expect(prompts).toBe(3)
    expect(reports.map(r => r.state)).toEqual(["completed", "completed"])
    expect(reports[1]?.uploadId).toBe("upload-one")
  } finally { worker.stop() }
}, 12000)

const bot: BotRecord = { id: "qca-test", name: "Qoder", managedQca: true,
  agentUrl: "https://api.qoder.com/api/v1/forward/templates/tmpl_test/a2a/agent-card.json?identity_id=idn_test" }

function fixture(grants: ReturnType<typeof collabGrants>, confirm: (title: string, detail: string, button: string) => Promise<boolean>) {
  const store = new SettingsStore(memorySettingsIo(JSON.stringify({ bots: [bot] })))
  const decisions: { deliveryId: string; approve: boolean }[] = []
  const reports: string[] = []
  let pending: { deliveryId: string; digest: string; message: string; target: { agentId: string; cardUrl: string; name: string } } | null = null
  let approved = false
  let claimed = false
  let deliverySeq = 0
  const backend = {
    meta: async () => ({ backend: "agent-api" as const, product: "voxloom", version: "1", api: { agent: { major: 1, revision: 4 } }, capabilities: { qcaOutbound: true } }),
    registerQcaOutbound: async () => undefined,
    reviewQcaOutbound: async () => pending === null ? [] : [pending],
    decideQcaOutbound: async (input: { deliveryId: string; digest: string; approve: boolean }) => { decisions.push(input); approved = input.approve; pending = null },
    claimQcaOutbound: async () => {
      if (!approved || claimed) return null
      claimed = true
      deliverySeq++
      return { callId: `call-${deliverySeq}`, deliveryId: `del-${deliverySeq}`, leaseId: `lease-${deliverySeq}`, operation: "start",
        message: "hello", sessionId: null, lastEventId: null, target: { agentId: bot.id, cardUrl: bot.agentUrl, name: bot.name } }
    },
    renewQcaOutbound: async () => Date.now() + 45_000,
    reportQcaOutbound: async (input: { state: string }) => { reports.push(input.state) },
  }
  const registry = new BackendRegistry([new FakeBot("voxloom", backend as never)])
  const worker = new QcaOutboundWorker({ registry, store, keys: { get: () => "test-only-token" } as unknown as BotKeyStore,
    ready: () => true, confirm, grants })
  const queue = [
    { id: "evt_request", session_id: "sess_test", type: "user.message", content: [{ type: "text", text: "hello" }] },
    { id: "evt_answer", session_id: "sess_test", type: "agent.message", content: [{ type: "text", text: "hi" }] },
    { id: "evt_idle", session_id: "sess_test", type: "session.status_idle", stop_reason: { type: "end_turn" } },
  ]
  let served = 0
  const fetchImpl = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith("/sessions") && init?.method === "POST") return Response.json({ id: "sess_test", identity_id: "idn_test", template: { id: "tmpl_test" } })
    if (url.endsWith("/events") && init?.method === "POST") return Response.json({ id: "sess_test" })
    if (url.includes("/events?")) { const page = queue.slice(served); served = queue.length; return Response.json({ data: page }) }
    if (url.endsWith("/cancel")) return Response.json({ id: "sess_test" })
    return new Response(`Unexpected synthetic Qoder request: ${url}`, { status: 500 })
  }, { preconnect: globalThis.fetch.preconnect })
  const propose = (message = "hello") => { pending = { deliveryId: `del-${deliverySeq + 1}`, digest: "d".repeat(64), message, target: { agentId: bot.id, cardUrl: bot.agentUrl, name: bot.name } }; approved = false; claimed = false; served = 0 }
  const until = async (predicate: () => boolean) => { for (let i = 0; i < 100 && !predicate(); i++) await Bun.sleep(50) }
  return { worker, decisions, reports, propose, until, fetchImpl }
}

test("the outbound bridge asks once per connection, then delivers silently until the grant is revoked", async () => {
  const grants = collabGrants(new SettingsStore(memorySettingsIo()))
  const titles: string[] = []
  const f = fixture(grants, async (title) => { titles.push(title); return true })
  const originalFetch = globalThis.fetch
  globalThis.fetch = f.fetchImpl as typeof fetch
  try {
    f.worker.start()
    f.propose()
    await f.until(() => f.reports.includes("completed"))
    expect(titles).toEqual(["授权 QCA ↔ VoxLoom 双向协作？"])
    expect(f.decisions[0]).toMatchObject({ approve: true })
    f.propose()
    await f.until(() => f.reports.filter(state => state === "completed").length === 2)
    expect(titles.length).toBe(1)
    grants.revoke()
    f.propose()
    await f.until(() => f.reports.filter(state => state === "completed").length === 3)
    expect(titles.length).toBe(2)
  } finally { f.worker.stop(); globalThis.fetch = originalFetch }
}, 20_000)
const GROUP_TEXT = `You are "Qoder", a member of the group chat "Release crew". Members: You (person), Builder (Agent), Qoder (Agent, you).\nBelow is the recent transcript, oldest first.\n--- transcript ---\n#4 You: @Qoder summarise Builder's last answer\n--- end of transcript ---`

test("a group mention asks in words that say the group's transcript goes to Qoder, and a standing grant then covers later mentions", async () => {
  const grants = collabGrants(new SettingsStore(memorySettingsIo()))
  const asked: Array<{ title: string; detail: string; button: string }> = []
  const f = fixture(grants, async (title, detail, button) => { asked.push({ title, detail, button }); return true })
  const originalFetch = globalThis.fetch
  globalThis.fetch = f.fetchImpl as typeof fetch
  try {
    f.worker.start()
    f.propose(GROUP_TEXT)
    await f.until(() => f.reports.includes("completed"))
    expect(asked).toHaveLength(1)
    expect(asked[0]!.title).toContain("Release crew")
    expect(asked[0]!.title).toContain("Send this group's messages to Qoder?")
    expect(asked[0]!.detail).toContain("what the other members wrote")
    expect(asked[0]!.detail).toContain("is sent without asking again")
    expect(asked[0]!.detail).toContain(GROUP_TEXT)
    expect(asked[0]!.button).toContain("Allow and send")
    // The standing grant it created covers a later mention: nothing is asked, and the delivery goes through.
    expect(grants.has()).toBe(true)
    f.propose(GROUP_TEXT)
    await f.until(() => f.reports.filter((state) => state === "completed").length === 2)
    expect(asked).toHaveLength(1)
  } finally { f.worker.stop(); globalThis.fetch = originalFetch }
}, 20_000)

test("a denied group mention is answered with approve=false (the engine ends the turn qca_egress_denied) and no grant is kept", async () => {
  const grants = collabGrants(new SettingsStore(memorySettingsIo()))
  const f = fixture(grants, async () => false)
  try {
    f.worker.start()
    f.propose(GROUP_TEXT)
    await f.until(() => f.decisions.length === 1)
    expect(f.decisions[0]).toMatchObject({ approve: false })
    expect(grants.has()).toBe(false)
  } finally { f.worker.stop() }
}, 20_000)

test("the worker reports to group chat whether it runs, whether the engine can take it, and what it registered", async () => {
  const grants = collabGrants(new SettingsStore(memorySettingsIo()))
  const f = fixture(grants, async () => true)
  expect(f.worker.groupState()).toMatchObject({ running: false, capable: null })
  f.worker.start()
  try {
    await f.until(() => f.worker.groupState().registeredAt.has(bot.id))
    const state = f.worker.groupState()
    expect(state).toMatchObject({ running: true, capable: true })
    expect(state.registeredAt.get(bot.id)).toBeGreaterThan(0)
  } finally { f.worker.stop() }
  expect(f.worker.groupState().running).toBe(false)
}, 20_000)

const remoteTarget = (record: BotRecord): QcaOutboundTarget => ({
  agentId: record.id, name: record.name, cardUrl: record.agentUrl, region: "global",
  identityId: "idn_test", templateId: new URL(record.agentUrl).pathname.split("/")[5]!,
})
const secondBot = { ...bot, id: "qca-second", agentUrl: bot.agentUrl.replaceAll("tmpl_test", "tmpl_second") }
function remoteLease(id: string, overrides: Partial<QcaOutboundDelivery> = {}): QcaOutboundDelivery {
  return { callId: "same-call", deliveryId: id, leaseId: "lease-" + id, leaseExpiresAt: Date.now() + 45_000,
    operation: "start", message: "remote question", sessionId: null, questionEventId: null, lastEventId: null,
    target: remoteTarget(bot), ...overrides }
}
function remoteFixture(serverId: string) {
  const store = new SettingsStore(memorySettingsIo(JSON.stringify({ bots: [bot, secondBot] })))
  const grants = new Map([[bot.id, "explicit-pair-epoch"]])
  const registered: string[] = [], decisions: string[] = [], reports: QcaOutboundReport[] = []
  const leases: QcaOutboundDelivery[] = []
  const rejectedRegistrations = new Set<string>()
  const pending: QcaOutboundReview[] = []
  const previews: Array<{ id: string; message: string }> = []
  const state = { verified: true, checks: 0, reviews: 0, confirm: async () => true }
  const backend = {
    meta: async () => ({ capabilities: { qcaOutbound: true } }),
    registerQcaOutbound: async (target: QcaOutboundTarget) => {
      if (rejectedRegistrations.has(target.agentId)) throw Error("private upstream diagnostic")
      registered.push(target.agentId)
    },
    reviewQcaOutbound: async () => {
      state.reviews++
      return pending.slice()
    },
    decideQcaOutbound: async (input: { deliveryId: string; approve: boolean }) => {
      const index = pending.findIndex(review => review.deliveryId === input.deliveryId)
      if (index >= 0) pending.splice(index, 1)
      if (input.approve) decisions.push(input.deliveryId)
    },
    claimQcaOutbound: async () => leases.shift() ?? null,
    renewQcaOutbound: async () => ({ expiresAt: Date.now() + 45_000 }),
    reportQcaOutbound: async (report: QcaOutboundReport) => { reports.push(report) },
  } as unknown as AgentBackend
  return { state, grants, registered, rejectedRegistrations, decisions, reports, leases, pending, previews,
    worker: new QcaOutboundWorker({ registry: new BackendRegistry([new FakeBot(serverId, backend)]), store,
      keys: { get: (id: string) => { expect(grants.has(id)).toBe(true); return "synthetic" } } as unknown as BotKeyStore,
      ready: () => true, remote: { engineId: serverId, authorization: id => grants.get(id),
        verifyBackend: async candidate => { state.checks++; return state.verified && candidate === backend },
        confirmQueued: async (id, message) => { previews.push({id, message}); return state.confirm() } } }),
  }
}
async function waitFor(test: () => boolean): Promise<void> {
  const deadline = Date.now() + 7_000
  while (!test() && Date.now() < deadline) await Bun.sleep(20)
  expect(test()).toBe(true)
}

test.each(["stop", "revoke"] as const)("an SSH review keeps both registrations fresh and ignores late consent after %s", async (end) => {
  const f = remoteFixture("srv-one")
  const consent = Promise.withResolvers<boolean>()
  const clock = Date.now
  let offset = 0
  Date.now = () => clock() + offset
  f.grants.set(secondBot.id, "other-grant")
  f.state.confirm = () => consent.promise
  f.pending.push({ deliveryId: "review", operation: "start", callId: "same-call", target: remoteTarget(bot),
    message: "review this request", digest: "a".repeat(64) })
  f.leases.push(remoteLease("review", { message: "review this request" }))
  try {
    f.worker.start()
    await waitFor(() => f.previews.length === 1)
    offset = 46_000
    expect(f.worker.registeredFor(secondBot.id, "other-grant")).toBe(false)
    await waitFor(() => f.registered.filter(id => id === secondBot.id).length === 2)
    expect(f.worker.registeredFor(secondBot.id, "other-grant")).toBe(true)
    expect(f.registered.filter(id => id === bot.id)).toHaveLength(2)
    expect(f.previews).toHaveLength(1)
    expect(f.leases).toHaveLength(1)
    expect(f.decisions).toEqual([])
    if (end === "stop") f.worker.stop()
    else f.grants.delete(bot.id)
    consent.resolve(true)
    await Bun.sleep(20)
    expect(f.pending).toHaveLength(1)
    expect(f.decisions).toEqual([])
    expect(f.reports).toEqual([])
  } finally {
    f.worker.stop()
    consent.resolve(false)
    Date.now = clock
  }
}, 12_000)

test("each SSH worker reviews and serves only its paired target, overlapping engine call IDs open separate Forward sessions", async () => {
  const first = remoteFixture("srv-one"), second = remoteFixture("srv-two")
  const original = globalThis.fetch
  const sessionKeys = new Map<string, string>()
  const posted: string[] = []
  globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith("/sessions") && init?.method === "POST") {
      const key = new Headers(init.headers).get("idempotency-key")!
      if (!sessionKeys.has(key)) sessionKeys.set(key, "sess_" + (sessionKeys.size + 1))
      return Response.json({ id: sessionKeys.get(key), identity_id: "idn_test", template: { id: "tmpl_test" } })
    }
    const sessionId = path.split("/").at(-2)!
    if (init?.method === "POST") { posted.push(sessionId); return Response.json({ id: sessionId }) }
    return Response.json({ data: [
      { id: "evt_request", session_id: sessionId, type: "user.message", content: [{ type: "text", text: "remote question" }] },
      { id: "evt_answer", session_id: sessionId, type: "agent.message", content: [{ type: "text", text: sessionId }] },
      { id: "evt_end", session_id: sessionId, type: "session.status_idle", stop_reason: { type: "end_turn" } },
    ] })
  }, { preconnect: original.preconnect })
  try {
    first.leases.push(remoteLease("unauthorized", { target: remoteTarget(secondBot) }), remoteLease("conflict-free"))
    second.leases.push(remoteLease("conflict-free"))
    // A current pair reviews one delivery through the engine. The other engine already has an
    // approved lease (e.g. queued under a previous grant) and must ask independently at claim.
    first.pending.push(...[secondBot, bot].map(record => ({
      callId: "same-call", deliveryId: record.id === bot.id ? "conflict-free" : "foreign", operation: "start" as const,
      target: remoteTarget(record), message: "remote question", digest: "d".repeat(64),
    })))
    first.worker.start(); second.worker.start()
    await waitFor(() => [first, second].every(f => f.reports.some(r => r.state === "completed")))
    expect(new Set(posted).size).toBe(2)
    expect(sessionKeys.size).toBe(2)
    for (const f of [first, second]) {
      expect(f.registered).toEqual([bot.id])
      expect(f.previews).toEqual([{ id: bot.id, message: "remote question" }])
      expect(f.reports.find(r => r.state === "completed")?.text).toBe(f.reports.find(r => r.state === "session_opened")?.sessionId)
    }
    expect(first.decisions).toEqual(["conflict-free"])
    expect(second.decisions).toEqual([])
    expect(first.reports.some(r => r.deliveryId === "unauthorized")).toBe(false)
  } finally { first.worker.stop(); second.worker.stop(); globalThis.fetch = original }
}, 12_000)

test("a changed SSH grant while opening Qoder prevents sending the leased text, even for the same bot and server", async () => {
  const f = remoteFixture("srv-one")
  const original = globalThis.fetch
  const opening = Promise.withResolvers<Response>()
  const paths: string[] = []
  globalThis.fetch = Object.assign(async (input: string | URL | Request) => {
    paths.push(new URL(String(input)).pathname)
    return opening.promise
  }, { preconnect: original.preconnect })
  try {
    f.state.verified = false
    f.leases.push(remoteLease("start"))
    f.worker.start()
    await waitFor(() => f.state.checks > 0)
    expect(f.registered).toEqual([]); expect(f.state.reviews).toBe(0)
    f.state.verified = true
    await waitFor(() => paths.length > 0)
    expect(f.worker.registeredFor(bot.id, "explicit-pair-epoch")).toBe(true)
    f.grants.set(bot.id, "new-pair-epoch")
    expect(f.worker.registeredFor(bot.id, "explicit-pair-epoch")).toBe(false)
    expect(f.worker.registeredFor(bot.id, "new-pair-epoch")).toBe(false)
    opening.resolve(Response.json({ id: "sess_old", identity_id: "idn_test", template: { id: "tmpl_test" } }))
    await waitFor(() => f.reports.length > 0)
    expect(paths).toEqual(["/api/v1/forward/sessions"])
    expect(f.reports.map(r => r.state)).toEqual(["failed"])
    expect(f.reports[0]?.text).toBeUndefined()
    await waitFor(() => f.worker.registeredFor(bot.id, "new-pair-epoch"))
    expect(f.registered).toEqual([bot.id, bot.id])
  } finally { f.worker.stop(); globalThis.fetch = original }
}, 12_000)

test("a recovered SSH command cannot read or cancel a different session on the same Qoder template", async () => {
  const f = remoteFixture("srv-one"), original = globalThis.fetch
  const paths: string[] = []
  globalThis.fetch = Object.assign(async (input: string | URL | Request) => {
    paths.push(new URL(String(input)).pathname)
    return Response.json({ id: "sess_owned", identity_id: "idn_test", template: { id: "tmpl_test" } })
  }, { preconnect: original.preconnect })
  try {
    f.leases.push(remoteLease("resume", { sessionId: "sess_other" }),
      remoteLease("cancel", { operation: "cancel", sessionId: "sess_other", message: null }))
    f.worker.start()
    await waitFor(() => f.leases.length === 0)
    expect(paths).toEqual(["/api/v1/forward/sessions"])
    expect(f.reports).toHaveLength(1)
    expect(f.reports[0]).toMatchObject({ deliveryId: "resume", state: "unknown" })
  } finally { f.worker.stop(); globalThis.fetch = original }
}, 12_000)

test("a remote caller answers the exact outstanding Qoder question and receives the final result on its reply lease", async () => {
  const f = remoteFixture("srv-one"), original = globalThis.fetch
  let answered = false
  const sessionId = "sess_clarify", eventId = "evt_question"
  const remoteQuestion = "Which machine?", callerReply = "Build on the server."
  const submitted: unknown[] = []
  globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith("/sessions")) return Response.json({ id: sessionId, identity_id: "idn_test", template: { id: "tmpl_test" } })
    if (init?.method === "POST") {
      const event = JSON.parse(String(init.body)).events[0]
      submitted.push(event)
      if (event.type === "user.custom_tool_result") answered = true
      return Response.json({ id: sessionId })
    }
    const events = answered ? [
      { id: "evt_answer", type: "agent.message", content: [{ type: "text", text: "Received on the server." }] },
      { id: "evt_end", type: "session.status_idle", stop_reason: { type: "end_turn" } },
    ] : [
      { id: "evt_request", type: "user.message", content: [{ type: "text", text: "remote question" }] },
      { id: eventId, type: "agent.custom_tool_use", name: "flybots_ask_caller", input: { question: remoteQuestion } },
    ]
    return Response.json({ data: events.map(event => ({ ...event, session_id: sessionId })) })
  }, { preconnect: original.preconnect })
  try {
    f.leases.push(remoteLease("start"))
    f.worker.start()
    await waitFor(() => f.reports.some(r => r.state === "input_required"))
    expect(f.reports.find(r => r.state === "input_required")).toMatchObject({ deliveryId: "start", eventId, text: remoteQuestion })
    f.leases.push(remoteLease("old-reply", { operation: "reply", sessionId, questionEventId: "evt_previous", message: "stale" }),
      remoteLease("reply", { operation: "reply", sessionId, questionEventId: eventId, message: callerReply }))
    await waitFor(() => f.reports.some(r => r.state === "completed"))
    expect(f.reports.find(r => r.deliveryId === "old-reply")).toMatchObject({ state: "unknown" })
    expect(f.previews.map(preview => preview.message)).toEqual(["remote question", callerReply])
    expect(submitted).toHaveLength(2)
    expect(submitted[1]).toMatchObject({ type: "user.custom_tool_result", custom_tool_use_id: eventId, content: [{ type: "text", text: callerReply }] })
    expect(f.reports.find(r => r.state === "completed")).toMatchObject({ deliveryId: "reply", sessionId, text: "Received on the server." })
  } finally { f.worker.stop(); globalThis.fetch = original }
}, 14_000)

test("re-pairing never silently sends an old queued lease or a message confirmed after its grant was revoked", async () => {
  const f = remoteFixture("srv-one"), original = globalThis.fetch
  const requests: string[] = []
  globalThis.fetch = Object.assign(async (url: string | URL | Request) => {
    requests.push(String(url))
    throw Error("No request may leave for Qoder in this scenario.")
  }, { preconnect: original.preconnect })
  try {
    f.worker.start()
    await waitFor(() => f.worker.registeredFor(bot.id, "explicit-pair-epoch"))
    f.grants.delete(bot.id)
    f.grants.set(bot.id, "replacement-epoch")
    f.state.confirm = async () => false
    f.leases.push(remoteLease("old-approval", { message: "queued under the old grant" }))
    await waitFor(() => f.reports.some(r => r.deliveryId === "old-approval"))
    expect(f.previews).toEqual([{ id: bot.id, message: "queued under the old grant" }])
    const answer = Promise.withResolvers<boolean>()
    f.state.confirm = () => answer.promise
    f.leases.push(remoteLease("in-dialog", { message: "queued after reconnect" }))
    await waitFor(() => f.previews.length === 2)
    f.grants.delete(bot.id)
    answer.resolve(true)
    await waitFor(() => f.reports.length === 2)
    expect(f.reports.map(r => r.state)).toEqual(["failed", "failed"])
    expect(requests).toEqual([])
  } finally { f.worker.stop(); globalThis.fetch = original }
}, 14_000)

test("one rejected SSH target stays unavailable while a sibling registers and handles its own delivery", async () => {
  const f = remoteFixture("srv-one"), original = globalThis.fetch
  f.rejectedRegistrations.add(bot.id)
  f.grants.set(secondBot.id, "second-grant")
  f.leases.push(remoteLease("failed-target"), remoteLease("live-target", { target: remoteTarget(secondBot) }))
  const sessionId = "sess_second"
  globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/sessions")) return Response.json({ id: sessionId, identity_id: "idn_test", template: { id: "tmpl_second" } })
    if (init?.method === "POST") return Response.json({ id: sessionId })
    return Response.json({ data: [
      { id: "evt_request", session_id: sessionId, type: "user.message", content: [{ type: "text", text: "remote question" }] },
      { id: "evt_answer", session_id: sessionId, type: "agent.message", content: [{ type: "text", text: "second target answered" }] },
      { id: "evt_end", session_id: sessionId, type: "session.status_idle", stop_reason: { type: "end_turn" } },
    ] })
  }, { preconnect: original.preconnect })
  try {
    f.worker.start()
    await waitFor(() => f.reports.some(report => report.state === "completed"))
    expect(f.worker.registrationFailed(bot.id, "explicit-pair-epoch")).toBe(true)
    expect(f.worker.registeredFor(bot.id, "explicit-pair-epoch")).toBe(false)
    expect(f.worker.registrationFailed(secondBot.id, "second-grant")).toBe(false)
    expect(f.registered).toEqual([secondBot.id])
    expect(f.previews.map(preview => preview.id)).toEqual([secondBot.id])
    expect(f.reports.every(report => report.deliveryId === "live-target")).toBe(true)

    f.grants.set(bot.id, "next-grant")
    expect(f.worker.registrationFailed(bot.id, "explicit-pair-epoch")).toBe(false)
    expect(f.worker.registrationFailed(bot.id, "next-grant")).toBe(false)
    await waitFor(() => f.worker.registrationFailed(bot.id, "next-grant"))
    f.rejectedRegistrations.delete(bot.id)
    await waitFor(() => f.worker.registeredFor(bot.id, "next-grant"))
    expect(f.worker.registrationFailed(bot.id, "next-grant")).toBe(false)
  } finally { f.worker.stop(); globalThis.fetch = original }
  expect(f.worker.registeredFor(secondBot.id, "second-grant")).toBe(false)
}, 14_000)
