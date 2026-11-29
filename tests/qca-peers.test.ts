import { expect, test } from "bun:test"
import { AgentApiError, type AgentBackend, type AgentInfo, type AgentRef } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import type { BotKeyStore } from "../src/main/key-store.ts"
import { QcaPeers, type QcaPeerGrant } from "../src/main/qca-peers.ts"
import { peerEngineFingerprint } from "../src/main/peer-engine-identity.ts"
import { managedQcaBackend } from "../src/main/qca-collaboration.ts"
import { collabGrants } from "../src/main/collab-grants.ts"
import { SettingsStore, memorySettingsIo, type BotRecord } from "../src/main/settings.ts"
import { FakeBackend, FakeBot } from "./fakes.ts"

const record: BotRecord = { id: "a2a-helper", name: "Helper", managedQca: true,
  agentUrl: "https://api.qoder.com/api/v1/forward/templates/tmpl_test/a2a/agent-card.json?identity_id=idn_test" }
const serverId = "srv-one"
const publicKey = "A".repeat(43)
const replacementKey = "B".repeat(43)
const a2aRef = { ownerAccountId: "a2a", agentId: "Helper" }

function fakeEngine(account: string, engineId: string, onTool?: () => Promise<void>) {
  const agent: AgentInfo = {
    ref: account + "/bot", ownerAccountId: account, agentId: "bot", revision: 1, name: "Bot", access: "owner",
    serviceProfile: "personal", kind: "local", enabled: true, callable: { submitTask: true, getTask: true, update: true },
  }
  const admissions: { workspaceId: string; allowedAgentRefs: readonly AgentRef[] }[] = []
  const accepts: string[] = []
  const finished: string[] = []
  const engine = Object.assign(new FakeBackend(), {
    agents: async () => [agent, { ...agent, agentId: "someone-else", ownerAccountId: "unrelated" }],
    admitManagedCloudParent: async (input: {workspaceId: string; allowedAgentRefs: readonly AgentRef[]}) => { admissions.push(input); return { taskId: "parent", expiresAt: Date.now()+10_000 } },
    invokeManagedCloudParent: async (input: {operation: string; args: Record<string, unknown>}) => {
      expect(input.operation).toBe("call")
      expect(input.args).toMatchObject({target:{agent_id:"bot",owner_account_id:account},message:"Inspect this job"})
      await onTool?.()
      return { reason: "egress_approval_required" }
    },
    reviewManagedCloudResult: async () => ({ result_text: "answer from " + account }),
    acceptManagedCloudResult: async () => { accepts.push(account); return { result_text: "answer from " + account } },
    finishManagedCloudParent: async (input: {state: string}) => { finished.push(input.state) },
    registerQcaOutbound: async () => {}, reviewQcaOutbound: async () => [], decideQcaOutbound: async () => {},
    claimQcaOutbound: async () => null, renewQcaOutbound: async () => ({expiresAt:Date.now()+10_000}), reportQcaOutbound: async () => {},
  })
  engine.metaValue = { ...engine.metaValue, capabilities: { managedCloudParents: true, qcaOutbound: true },
    engine: { id: engineId, publicKey, fingerprint: "fixture" } }
  return { engine, admissions, accepts, finished }
}

function fixture(onTool?: () => Promise<void>, ordinary = new FakeBackend(), adopted = false) {
  const bot: BotRecord = { ...record, ...(adopted ? { qcaHasOrdinaryHistory: true as const } : {}) }
  const store = new SettingsStore(memorySettingsIo())
  store.update(raw => { raw.bots = [bot]; raw.servers = [{id: serverId, host: "example.test", name: "Server"}] })
  const desk = fakeEngine("local-owner", "desk")
  const remote = fakeEngine("ssh-owner", "ssh-engine", onTool)
  const registry = new BackendRegistry([new FakeBot("voxloom", desk.engine), new FakeBot(serverId, remote.engine)])
  let remoteOwner = "ssh-owner"
  const keys = { get: () => "test-only-token" } as unknown as BotKeyStore
  const peers = new QcaPeers({ store, keys, registry, owner: () => remoteOwner })
  const grant: QcaPeerGrant = { botId: bot.id, serverId, engineId:peerEngineFingerprint({id:"ssh-engine",publicKey}), ownerAccountId:"ssh-owner", grantId:"grant-one" }
  const bind = () => store.update(raw => { raw.qcaPeerGrants = [grant] })
  const revoke = () => { store.update(raw => { delete raw.qcaPeerGrants; raw.bots = [{...bot,qcaLocalEpoch:"restored"}] }); peers.sync() }
  const cloud = managedQcaBackend(bot, ordinary, {
    owner: () => "local-owner", registry, keys, peers, confirm: async () => true,
    history: memorySettingsIo(), grants: collabGrants(store),
  })
  return { cloud, peers, desk, remote, grant, bind, revoke, registry, ordinary, setOwner: (owner: string) => {remoteOwner = owner} }
}

function forward() {
  const sessions: string[] = [], resumed: string[] = [], results: string[] = []
  let sequence = 0, cloudTarget = "local-owner"
  const reply = (id: string) => Response.json({id, identity_id:"idn_test", template:{id:"tmpl_test"}})
  const fetchImpl = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith("/sessions") && init?.method === "POST") {
      const id = "sess_" + (sessions.length+1); sessions.push(id); return reply(id)
    }
    const id = path.match(/\/sessions\/(sess_\d+)/u)?.[1]
    if (!id) throw Error("Unexpected fixture request " + path)
    if (path.endsWith(id)) { resumed.push(id); return reply(id) }
    if (path.endsWith("/cancel")) return reply(id)
    if (init?.method === "POST") {
      const event = JSON.parse(String(init.body)).events[0]
      if (event.type === "user.custom_tool_result") results.push(event.content[0].text)
      return reply(id)
    }
    if (!path.endsWith("/events")) throw Error("Unexpected fixture request " + path)
    const n = ++sequence
    return Response.json({data: [
      {id: "evt_user"+n, session_id:id, type:"user.message", content:[{type:"text", text:"Ask"}]},
      {id: "evt_tool"+n, session_id:id, type:"agent.custom_tool_use", name:"flybots_agent_call", input:{operation:"call",args:{target:{agent_id:"bot",owner_account_id:cloudTarget},message:"Inspect this job"}}},
      {id: "evt_answer"+n, session_id:id, type:"agent.message", content:[{type:"text",text:"ready"}]},
      {id: "evt_end"+n, session_id:id, type:"session.status_idle", stop_reason:{type:"end_turn"}},
    ]})
  }, { preconnect: globalThis.fetch.preconnect })
  return { sessions, resumed, results, fetchImpl: fetchImpl as typeof fetch, target: (owner: string) => { cloudTarget = owner } }
}

async function finished(cloud: AgentBackend, id: string) {
  for (let i=0; i<100; i++) {
    const run = await cloud.getRun(id)
    if (run.status !== "running") return run
    await Bun.sleep(5)
  }
  throw Error("Managed Qoder turn never settled")
}

test("a private QCA conversation delegates only to its selected machine's own Agents and resumes only inside that grant", async () => {
  const f = fixture(), cloud = forward()
  const previous = globalThis.fetch
  globalThis.fetch = cloud.fetchImpl
  const send = async () => {
    const run = await f.cloud.startRun({ agent:a2aRef, input:"Ask", conversation:"shared-local-id" })
    expect((await finished(f.cloud, run.taskId)).status).toBe("completed")
  }
  try {
    await send()
    f.bind(); cloud.target("ssh-owner")
    await send(); await send()
    expect(cloud.sessions).toEqual(["sess_1","sess_2"])
    expect(cloud.resumed).toEqual(["sess_2"])
    expect(f.remote.admissions).toHaveLength(2)
    expect(f.remote.admissions[0]).toMatchObject({workspaceId:"ssh-owner",allowedAgentRefs:[{ownerAccountId:"ssh-owner",agentId:"bot"}]})
    expect(cloud.results.map(text => JSON.parse(text).result_text)).toEqual(["answer from local-owner","answer from ssh-owner","answer from ssh-owner"])
    f.setOwner("other")
    await expect(f.cloud.startRun({agent:a2aRef,input:"after account change"})).rejects.toThrow(/changed/)
    expect(cloud.sessions).toHaveLength(2)
    f.revoke(); cloud.target("local-owner"); await send()
    expect(cloud.sessions).toHaveLength(3)
    expect(f.desk.accepts).toHaveLength(2)
  } finally { globalThis.fetch = previous; f.peers.stop() }
})

test("revocation while a server Agent handles a tool stops the original parent and withholds its answer", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const f = fixture(async () => { entered.resolve(); await release.promise })
  const cloud = forward(), previous = globalThis.fetch
  globalThis.fetch = cloud.fetchImpl
  try {
    f.bind(); cloud.target("ssh-owner")
    const run = await f.cloud.startRun({agent:a2aRef,input:"Ask"})
    await entered.promise
    f.revoke(); release.resolve()
    expect((await finished(f.cloud, run.taskId)).status).toBe("failed")
    expect(f.remote.finished).toEqual(["failed"])
    expect(f.remote.accepts).toEqual([])
    expect(cloud.results).toEqual([])
    expect(f.desk.admissions).toEqual([])
  } finally { release.resolve(); globalThis.fetch = previous; f.peers.stop() }
})

test("a promoted bot retains its ordinary A2A tasks, and refuses a history response belonging to another conversation", async () => {
  const old = new FakeBackend(), f = fixture(undefined,old,true)
  const older = {...old.run,taskId:"ordinary-task",conversation:"c1"}
  old.run = older
  old.history = {conversation:{id:"c1",agent:a2aRef},runs:[{run:older,input:"Earlier A2A message"}]}
  try {
    expect((await f.cloud.getRun("ordinary-task")).taskId).toBe("ordinary-task")
    expect((await f.cloud.conversationRuns("c1")).runs.map(t=>t.input)).toEqual(["Earlier A2A message"])
    await expect(f.cloud.conversationRuns("other")).rejects.toThrow(/another conversation/)
    old.failures.getRun = [new AgentApiError("not_found", "Should not go to A2A", 404)]
    await expect(f.cloud.getRun("flybots-qca-evicted")).rejects.toThrow(/No such Qoder turn/)
    expect(old.failures.getRun).toHaveLength(1)
  } finally { f.peers.stop() }
})

test("native consent reads the current engine identity twice even when the SDK client was reused", async () => {
  const f = fixture()
  try {
    f.bind()
    const initial = await f.peers.inspect(serverId)
    expect(initial).toEqual({engineId: f.grant.engineId, ownerAccountId: "ssh-owner"})
    f.remote.engine.metaValue.engine = { id: "ssh-engine", publicKey: replacementKey, fingerprint: "new" }
    expect(await f.peers.inspect(serverId)).toEqual({engineId: peerEngineFingerprint({id:"ssh-engine",publicKey:replacementKey}), ownerAccountId:"ssh-owner"})
    expect(f.peers.isReady(f.grant)).toBe(false)
    expect(f.remote.engine.calls.filter(method => method === "meta")).toHaveLength(2)
    await expect(f.cloud.startRun({agent:a2aRef,input:"After key replacement"})).rejects.toThrow(/changed/)
    expect(f.remote.admissions).toHaveLength(0)
  } finally { f.peers.stop() }
})

test("a 503 before admission cannot retry its Forward submission after the SSH grant is revoked", async () => {
  const f = fixture()
  const busy = Promise.withResolvers<void>()
  let posts = 0
  const previous = globalThis.fetch
  globalThis.fetch = Object.assign(async (_input: string | URL | Request, init?: RequestInit) => {
    expect(init?.method).toBe("POST")
    posts++
    busy.resolve()
    return Response.json({ error: { code: "session_materialization_busy" } }, { status: 503, headers: { "Retry-After": "1" } })
  }, { preconnect: previous.preconnect }) as typeof fetch
  try {
    f.bind()
    const run = await f.cloud.startRun({ agent: a2aRef, input: "Ask" })
    await busy.promise
    f.revoke()
    expect((await finished(f.cloud, run.taskId)).status).toBe("failed")
    expect(posts).toBe(1)
    expect(f.remote.admissions).toHaveLength(0)
  } finally { globalThis.fetch = previous; f.peers.stop() }
})

test("Network reports the actionable registration state of the authorized SSH identity", async () => {
  const f = fixture()
  try {
    f.bind()
    await f.peers.inspect(serverId)
    expect(f.peers.registrationStatus(f.grant).reason).toContain("register")
    f.setOwner("")
    expect(f.peers.registrationStatus(f.grant).reason).toContain("sign in")
    f.setOwner("different")
    expect(f.peers.registrationStatus(f.grant).reason).toContain("account changed")
    f.setOwner("ssh-owner")
    f.remote.engine.metaValue.engine = { id: "another", publicKey: replacementKey, fingerprint: "new" }
    await f.peers.inspect(serverId)
    expect(f.peers.registrationStatus(f.grant).reason).toContain("identity changed")
    f.remote.engine.metaValue.capabilities.qcaOutbound = false
    await expect(f.peers.inspect(serverId)).rejects.toThrow(/Update VoxLoom/)
    expect(f.peers.registrationStatus(f.grant).reason).toContain("Update")
  } finally { f.peers.stop() }
})
