import { expect, test } from "bun:test"
import { BackendRegistry } from "../src/main/backends.ts"
import { collabGrants } from "../src/main/collab-grants.ts"
import type { BotKeyStore } from "../src/main/key-store.ts"
import { QcaOutboundWorker } from "../src/main/qca-outbound.ts"
import { SettingsStore, memorySettingsIo, type BotRecord } from "../src/main/settings.ts"
import { FakeBot } from "./fakes.ts"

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
  const propose = () => { pending = { deliveryId: `del-${deliverySeq + 1}`, digest: "d".repeat(64), message: "hello", target: { agentId: bot.id, cardUrl: bot.agentUrl, name: bot.name } }; approved = false; claimed = false; served = 0 }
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