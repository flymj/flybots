// Group chat across TWO REAL ENGINES (phase G2), driven through this app's main-process services (GroupLinks + GroupsService), wired the way
// ../voxloom/tests/groups-link-e2e.test.ts wires two engines, and the way the app wires a computer and a server: each engine gets its own
// SSH A2A listener (`VOXLOOM_PERSONAL_SSH_A2A_ORIGIN` on 127.0.0.1, its own certificate), which is the address its `meta.engine.link` advertises
// and the one the other engine reaches through the ssh forwards (here loopback itself: both listeners are on this machine, as they are on the
// far side of the forwards). The model is the SCRIPTED local endpoint of tests/fake-model.ts: it stands in for a model, it is not one.
//
// Real here: two `voxloom up` processes with their own data directories, keys and executors, the person link (sign on each, put on each),
// creating a group on A, adding B's Agent (attest, add on the home, put the link), a mention of B's Agent posted on A and its reply seen through the
// merged view, A stopped (the group is readable through B, a post is queued), A restarted (the post is delivered once).
// NOT real here: ssh itself (the forwards), the renderer, a model that thinks.
// Run alone: it starts two engines and two executors.
import { afterAll, describe, expect, test } from "bun:test"
import { createHash, X509Certificate } from "node:crypto"
import { execFileSync } from "node:child_process"
import { chmodSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { LocalVoxloomBot } from "../src/main/backends.ts"
import { createCore, type Core } from "../src/main/core.ts"
import type { QcaGroupTargetView } from "../src/shared/groups.ts"
import type { AgentBackend, QcaOutboundDelivery } from "../vendor/voxloom-agent-client/src/index.ts"
import { reviewText } from "../src/main/qca-review.ts"
import { GroupLinks } from "../src/main/group-links.ts"
import { GroupsService } from "../src/main/groups.ts"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import type { GroupStreamView } from "../src/shared/groups.ts"
import { CHANNELS, EVENT_GROUP } from "../src/shared/ipc.ts"
import type { ModelAddOutcome, NewAgentOutcome, Result, SecureRequestView } from "../src/shared/model.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { startFakeModel, type FakeModel } from "./fake-model.ts"
import { extractVoxloomForTest, voxloomProblem, voxloomUnderTest } from "./voxloom-source.ts"

afterAll(cleanup)

const options = { allowWorkingTree: true }
const problem = voxloomProblem(options)
if (problem !== null) console.warn(`[integration-groups-links] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip
const KEY = "sk-fake-group-links-key-0123456789"

const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }
/** `waitFor` for a check that is asynchronous. */
async function until(check: () => Promise<boolean>, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
const freePort = (): number => { const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }); const port = probe.port!; probe.stop(true); return port }

interface Machine { core: Core; model: FakeModel; origin: string; certPin: string; agent: { ownerAccountId: string; agentId: string } }

/** One engine as the app starts it: its own binary wrapper and data directory, its SSH A2A listener (own certificate), a model, and one Agent. */
async function machine(source: string, label: string, agentName: string): Promise<Machine> {
  const dir = tempDir()
  const bin = join(dir, "voxloom")
  writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
  chmodSync(bin, 0o755)
  const cert = join(dir, "cert.pem")
  const key = join(dir, "key.pem")
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-days", "30", "-keyout", key, "-out", cert], { stdio: "ignore" })
  const origin = `https://127.0.0.1:${freePort()}`
  const certPin = createHash("sha256").update(new X509Certificate(readFileSync(cert)).raw).digest("hex")
  const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined,
    VOXLOOM_PERSONAL_SSH_A2A_ORIGIN: origin, VOXLOOM_PERSONAL_SSH_A2A_CERT: cert, VOXLOOM_PERSONAL_SSH_A2A_KEY: key }
  const desktop: DesktopHooks = { ...noDesktop, showSecureInput: () => undefined, closeSecureInput: () => undefined, secureEnded: () => undefined }
  const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop })
  const model = startFakeModel({ selfName: agentName })
  const sink = { send: () => true }
  const main = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: sink as never, surface: "main" })
  const secure = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink, surface: "secure" })
  await core.start()
  await waitFor(() => core.keys.login === "ok", 90_000, `login of ${label} (sidecar ${JSON.stringify(core.sidecar.view)})`)
  const added = ok<ModelAddOutcome>(await main(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: "scripted", label: "Scripted", baseUrl: model.url, models: ["fake-1"] } }))
  expect(added.status).toBe("awaiting_key")
  const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
  expect(ok<{ status: string }>(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { apiKey: KEY } }))).toEqual({ status: "done" })
  await core.secure.whenIdle()
  await waitFor(() => core.sidecar.view.ready?.model === "ready", 90_000, `the model of ${label}`)
  const made = ok<NewAgentOutcome>(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: `6a0b0000-0000-4000-8000-${label === "a" ? "0000000000a1" : "0000000000b1"}`, name: agentName, skills: [] }))
  if (made.status !== "done") throw new Error(`Agent of ${label} was not created: ${made.status}`)
  return { core, model, origin, certPin, agent: { ownerAccountId: made.agent.ownerAccountId, agentId: made.agent.agentId } }
}

suite(`group chat across two real engines (${voxloomUnderTest(options)})`, () => {
  test("person link, a group on A with B's Agent, a mention answered across engines, A away (readable through B, a post waits), A back (delivered once)", async () => {
    console.log(`[integration-groups-links] running against ${voxloomUnderTest(options)}`)
    const source = extractVoxloomForTest(options)
    const a = await machine(source, "a", "Alpha")
    const b = await machine(source, "b", "Beta")
    try {
      // B is a "server" of the app: its own bot in the registry the services read through (the app's own LocalVoxloomBot, as servers.ts makes it).
      const botB = new LocalVoxloomBot({ sidecar: b.core.sidecar, keys: b.core.keys, server: { id: "srv-1", name: "devbox", host: "devbox.example" } })
      a.core.registry.add(botB)
      const coreOf = (id: string): Core => (id === "voxloom" ? a.core : b.core)
      const engines = () => ["voxloom", "srv-1"].map((botId) => {
        const core = coreOf(botId)
        const key = core.keys.current()
        const origin = core.sidecar.origin
        return { botId, generation: origin === null || key === null || key.origin !== origin ? null : `${origin}\n${key.token}` }
      })
      const ownAccount = (botId: string): string | null => coreOf(botId).keys.current()?.account.accountId ?? null
      const store = new SettingsStore(memorySettingsIo())
      const links = new GroupLinks({
        registry: a.core.registry, engines, ownAccount,
        machines: () => [{ botId: "voxloom", name: "VoxLoom", local: true }, { botId: "srv-1", name: "devbox", local: false }],
        personId: { get: () => store.read().personId ?? null, set: (id) => { store.update((raw) => { raw.personId = id }) } },
      })
      const registered: QcaGroupTargetView[] = []
      const groups = new GroupsService({ registry: a.core.registry, engines, ownAccount, links, qcaTargets: () => registered, backoffMs: () => 200, historyTimeoutMs: 20_000 })

      // What each engine advertises under this setup: the SSH A2A origin it was started with, with the SHA-256 of its certificate.
      const factsA = await links.facts("voxloom")
      const factsB = await links.facts("srv-1")
      if (typeof factsA === "string" || typeof factsB === "string") throw new Error(`group links are not offered: ${String(factsA)} / ${String(factsB)}`)
      expect(factsA.link).toEqual({ origin: a.origin, certPin: a.certPin })
      expect(factsB.link).toEqual({ origin: b.origin, certPin: b.certPin })
      expect(factsA.engineId).not.toBe(factsB.engineId)

      // The person link: signed by each engine, stored on each; a second pass changes nothing.
      await links.sync()
      expect((await links.view()).machines.map((m) => [m.botId, m.state, m.link, m.canHost])).toEqual([["voxloom", "ready", "linked", true], ["srv-1", "ready", "linked", true]])
      const stored = async (core: Core) => ok<unknown[]>({ ok: true, value: await core.registry.call("voxloom", (backend) => backend.personLinks!()) }).length
      expect(await stored(a.core)).toBe(1)
      expect(await stored(b.core)).toBe(1)
      await links.sync()
      expect(await stored(a.core)).toBe(1)

      // The SSH engine sequences the room. The desktop registers/attests its cloud Agent and authorizes the transcript locally.
      const cloud = { ownerAccountId: a.agent.ownerAccountId, agentId: "qca-cloud-peer" }
      const engine = <T,>(run: (backend: AgentBackend) => Promise<T>) => a.core.registry.call("voxloom", run)
      await engine(backend => backend.registerQcaOutbound!({ agentId: cloud.agentId, name: "CloudPeer", region: "global", templateId: "tmpl_integration", identityId: "idn_integration", cardUrl: "https://api.qoder.com/api/v1/forward/templates/tmpl_integration/a2a/agent-card.json?identity_id=idn_integration" }))
      registered.push({ botId: cloud.agentId, name: "CloudPeer", state: "ready", agent: cloud })
      const peerRoom = await groups.create("srv-1", { name: "Remote review", agents: [b.agent, cloud], routing: { policy: "mention_only" } })
      expect(peerRoom.members.find(member => member.kind === "agent" && member.agent.agentId === cloud.agentId)).toMatchObject({ agentKind: "qca", machine: "This computer" })
      await until(async () => (await groups.get("srv-1", peerRoom.groupId)).members.some(m => m.kind === "agent" && m.agent.agentId === cloud.agentId && m.presence === "connected"), 60_000, "the QCA member engine to connect")
      await groups.post("srv-1", peerRoom.groupId, { eventId: "fb-peer-review-01", text: "ROUTE-TO-CLOUD-TEST", mentions: [b.agent] })
      let review = await engine(backend => backend.reviewQcaOutbound!())
      await until(async () => { review = await engine(backend => backend.reviewQcaOutbound!()); return review.length > 0 }, 120_000, "the remote Agent's mention to reach the desktop QCA egress review")
      expect(reviewText(review[0]!).group).toBe("Remote review")
      await engine(backend => backend.decideQcaOutbound!({ deliveryId: review[0]!.deliveryId, digest: review[0]!.digest, approve: true }))
      let delivery: QcaOutboundDelivery | null = null
      await until(async () => { delivery = await engine(backend => backend.claimQcaOutbound!()); return delivery !== null }, 30_000, "the approved QCA delivery")
      const claimed = delivery as QcaOutboundDelivery | null
      if (claimed === null) throw new Error("The approved cloud review was not claimed.")
      const report = (eventId: string, state: "session_opened" | "running" | "completed", text?: string) => engine(backend => backend.reportQcaOutbound!({
        deliveryId: claimed.deliveryId, leaseId: claimed.leaseId, eventId, state, sessionId: "sess_peer_review", ...(text === undefined ? {} : { text }),
      }))
      await report("peer-session", "session_opened")
      await report("peer-running", "running")
      await report("peer-reply", "completed", "@Beta review approved.")
      await until(async () => {
        const { events } = await groups.history("srv-1", peerRoom.groupId, { limit: 100 })
        return events.filter(e => e.type === "turn.ended" && e.outcome === "replied").length === 3
      }, 120_000, "the home to sequence the QCA reply and the remote Agent's answer")
      const peerHistory = (await groups.history("srv-1", peerRoom.groupId, { limit: 100 })).events
      expect(peerHistory.flatMap(e => e.type === "message.posted" && e.author.kind === "agent" ? [e.author.agent] : [])).toEqual([b.agent, cloud, b.agent])
      expect(peerHistory.flatMap(e => e.type === "turn.granted" ? [e.reason] : [])).toEqual(["mention", "relay", "relay"])

      // Create on A with A's Agent, then add B's Agent (attest on B, add on A, put the link on B).
      const created = await groups.create("voxloom", { name: "Two machines", agents: [a.agent] })
      expect(created.place).toMatchObject({ homeName: "This computer", viaHome: true })
      const withBeta = await groups.addAgents("voxloom", created.groupId, [b.agent])
      const gid = created.groupId
      expect(withBeta.members.flatMap((m) => (m.kind === "agent" ? [[m.name, m.machine]] : []))).toEqual([["Alpha", "This computer"], ["Beta", "devbox"]])
      expect(JSON.stringify(withBeta)).not.toMatch(/"token"|certPin|127\.0\.0\.1|eng_|publicKey/u)

      // B holds a full copy and the merged list shows ONE row.
      await until(async () => (await b.core.registry.call("voxloom", (backend) => backend.listGroups!())).some((row) => row.groupId === gid), 60_000, "B's copy of the group")
      const rows = await groups.list()
      expect(rows.filter((row) => row.groupId === gid)).toHaveLength(1)
      expect(rows.find((row) => row.groupId === gid)).toMatchObject({ botId: "voxloom", place: { viaHome: true, away: false } })

      // Open the group (through the home) and mention B's Agent: it runs on B, and its reply is in the merged view.
      const received: GroupStreamView[] = []
      const sink = { send: (channel: string, message: GroupStreamView) => { if (channel === EVENT_GROUP) received.push(message); return true } }
      await groups.openGroup("voxloom", gid, sink)
      const seqs = (): number[] => received.flatMap((m) => (m.type === "event" ? [m.event.seq] : []))
      const kinds = (): string[] => received.flatMap((m) => (m.type === "event" ? [m.event.type] : []))
      await waitFor(() => received.some((m) => m.type === "state" && m.state === "live"), 30_000, "the stream")
      const posted = await groups.post("voxloom", gid, { eventId: "fb-links-0001", text: "@Beta hello from the other machine", mentions: [b.agent] })
      expect(posted.queued).toBe(false)
      await waitFor(() => kinds().filter((k) => k === "turn.ended").length === 1, 120_000, `Beta's turn to end (events so far: ${kinds().join(", ")})`)
      const reply = received.flatMap((m) => (m.type === "event" && m.event.type === "message.posted" && m.event.author.kind === "agent" ? [m.event] : []))[0]!
      expect(reply).toMatchObject({ author: { kind: "agent", agent: b.agent } })
      expect((reply as { text: string }).text.length).toBeGreaterThan(0)
      const ended = received.flatMap((m) => (m.type === "event" && m.event.type === "turn.ended" ? [m.event] : []))[0]!
      expect(ended).toMatchObject({ agent: b.agent, outcome: "replied" })
      const before = (await groups.get("voxloom", gid)).headSeq
      // Presence as the home reports it.
      await until(async () => (await groups.get("voxloom", gid)).members.some((m) => m.kind === "agent" && m.name === "Beta" && m.presence === "connected"), 30_000, "Beta's engine connected")

      // A goes away: the app reads through B's copy; the group is readable and the home is said to be away; a post is queued.
      await a.core.sidecar.stop()
      await waitFor(() => engines()[0]!.generation === null, 30_000, "A to be seen as stopped")
      groups.reconcile()
      expect(groups.open).toEqual([`srv-1/${gid}`])
      await until(async () => (await groups.get("voxloom", gid)).place.away === true, 120_000, "B to notice that the home is away")
      const away = await groups.get("voxloom", gid)
      expect(away).toMatchObject({ botId: "srv-1", headSeq: before, place: { homeName: "This computer", viaHome: false, away: true } })
      expect(away.place.reason).not.toBeNull()
      const history = await groups.history("voxloom", gid, { limit: 50 })
      expect(history.events.at(-1)!.seq).toBe(before)
      await expect(groups.update("voxloom", gid, { name: "renamed while away" })).rejects.toMatchObject({ message: "This group lives on This computer, which is not connected" })
      const queued = await groups.post("voxloom", gid, { eventId: "fb-links-0002", text: "written while the home is away", mentions: [] })
      expect(queued).toMatchObject({ queued: true, event: { seq: 0 } })
      expect((await groups.get("voxloom", gid)).queued.map((post) => post.eventId)).toEqual(["fb-links-0002"])

      // A comes back: the copy delivers the post once, in order; the stream returns to the home and shows it once.
      await a.core.sidecar.start()
      await waitFor(() => engines()[0]!.generation !== null, 90_000, "A to be connected again")
      groups.reconcile()
      await waitFor(() => received.some((m) => m.type === "event" && m.event.type === "message.posted" && m.event.eventId === "fb-links-0002"), 180_000, "the queued post to be delivered")
      await until(async () => (await groups.get("voxloom", gid)).queued.length === 0, 60_000, "the outbox to be empty")
      const delivered = (await groups.history("voxloom", gid, { limit: 200 })).events.filter((event) => event.eventId === "fb-links-0002")
      expect(delivered).toHaveLength(1)
      expect(received.filter((m) => m.type === "event" && m.event.eventId === "fb-links-0002")).toHaveLength(1)
      expect(new Set(seqs()).size).toBe(seqs().length)
      expect(seqs()).toEqual([...seqs()].sort((x, y) => x - y))
      const back = await groups.get("voxloom", gid)
      expect(back).toMatchObject({ botId: "voxloom", place: { viaHome: true, away: false } })
      expect(groups.open).toEqual([`voxloom/${gid}`])
      expect(received.some((m) => m.type === "state" && m.state === "closed")).toBe(false)
      groups.stop()
    } finally {
      a.model.stop(); b.model.stop()
      await Promise.all([a.core.stop(), b.core.stop()])
    }
  }, 600_000)
})
