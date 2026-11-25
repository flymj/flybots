// Group chat with OTHER PEOPLE (phase G5) across TWO REAL ENGINES owned by DIFFERENT accounts, with NO person link. Each "desktop" is a full
// `createCore` (its own sidecar, keys, registry, services, clipboard, native confirmations); both engines serve the PUBLIC-style TLS A2A listener on
// loopback (`VOXLOOM_PERSONAL_A2A_ORIGIN` with a self-signed certificate that peers pin), wired the way ../voxloom/tests/groups-people-e2e.test.ts does.
//
// Real here: two `voxloom up` processes (own data dir, executor, engine key, owner account), the invitation (created on the home, copied by the main
// process, previewed and accepted by the other desktop's main process), replication, a mention of B's Agent from A, presence (heartbeat / appear offline),
// the owner's controls (ask me first), a held draft approved, and the removal of B. NOT real: the model (scripted, tests/fake-model.ts), the renderer, ssh.
// Run alone: it starts two engines and two executors.
import { afterAll, describe, expect, test } from "bun:test"
import { createHash, X509Certificate } from "node:crypto"
import { execFileSync } from "node:child_process"
import { chmodSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCore, type Core } from "../src/main/core.ts"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import type { GroupEventView } from "../src/shared/groups.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { ModelAddOutcome, NewAgentOutcome, Result, SecureRequestView } from "../src/shared/model.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { startFakeModel, type FakeModel } from "./fake-model.ts"
import { extractVoxloomForTest, voxloomProblem, voxloomUnderTest } from "./voxloom-source.ts"

afterAll(cleanup)
const options = { allowWorkingTree: true }
const problem = voxloomProblem(options)
if (problem !== null) console.warn(`[integration-groups-people] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip
const KEY = "sk-fake-group-people-key-0123456789"

const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }
const freePort = (): number => { const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }); const port = probe.port!; probe.stop(true); return port }

interface Desktop { core: Core; model: FakeModel; agent: { ownerAccountId: string; agentId: string }; clipboard: { text: string }; removals: string[] }

async function desktop(source: string, label: string, agentName: string): Promise<Desktop> {
  const dir = tempDir()
  const bin = join(dir, "voxloom")
  writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
  chmodSync(bin, 0o755)
  const cert = join(dir, "cert.pem")
  const key = join(dir, "key.pem")
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-days", "30", "-keyout", key, "-out", cert], { stdio: "ignore" })
  void createHash("sha256").update(new X509Certificate(readFileSync(cert)).raw).digest("hex")
  const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined,
    VOXLOOM_PERSONAL_A2A_ORIGIN: `https://127.0.0.1:${freePort()}`, VOXLOOM_PERSONAL_A2A_CERT: cert, VOXLOOM_PERSONAL_A2A_KEY: key }
  const clipboard = { text: "" }
  const removals: string[] = []
  const hooks: DesktopHooks = { ...noDesktop, confirmRemovePerson: async ({ person, note }) => { removals.push(`${person}: ${note}`); return true }, confirmLeaveGroup: async () => true }
  const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop: hooks,
    clipboard: { readText: async () => clipboard.text, writeText: (text: string) => { clipboard.text = text } }, groups: { backoffMs: () => 200, historyTimeoutMs: 20_000 } })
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
  return { core, model, clipboard, removals, agent: { ownerAccountId: made.agent.ownerAccountId, agentId: made.agent.agentId } }
}

const events = async (d: Desktop, groupId: string): Promise<GroupEventView[]> => (await d.core.groups.history("voxloom", groupId, { limit: 200 })).events
const outcomes = async (d: Desktop, groupId: string) => (await events(d, groupId)).flatMap((e) => (e.type === "turn.ended" ? [e] : []))
const replies = async (d: Desktop, groupId: string, agent: { agentId: string }) => (await events(d, groupId)).flatMap((e) => (e.type === "message.posted" && e.author.kind === "agent" && e.author.agent.agentId === agent.agentId ? [e] : []))

suite(`groups with other people across two real engines of different accounts (${voxloomUnderTest(options)})`, () => {
  test("invite -> preview -> accept -> mention -> reply on both -> offline -> owner_offline -> ask me -> draft approved -> removed -> read-only", async () => {
    console.log(`[integration-groups-people] running against ${voxloomUnderTest(options)}`)
    const source = extractVoxloomForTest(options)
    const a = await desktop(source, "a", "Alpha")
    const b = await desktop(source, "b", "Beta")
    try {
      expect(a.agent.ownerAccountId).not.toBe(b.agent.ownerAccountId)
      for (const d of [a, b]) { d.core.presence.used(); await d.core.presence.beat() }

      // A: the group, and an invitation. The page would get a handle and a fingerprint; main copies the code to A's clipboard.
      const created = await a.core.groups.create("voxloom", { name: "Two people", agents: [a.agent] })
      const gid = created.groupId
      const invite = await a.core.groupPeople.invite("voxloom", gid, { expiresInDays: 2, note: "welcome" })
      if (invite.status !== "ready") throw new Error(`no invitation: ${JSON.stringify(invite)}`)
      expect(JSON.stringify(invite)).not.toContain("vxgi1_")
      await a.core.groupPeople.copyInvite(invite.handle)
      expect(a.clipboard.text).toMatch(/^vxgi1_/u)
      expect((await a.core.groupPeople.invitations("voxloom", gid)).invitations.map((i) => i.state)).toEqual(["open"])

      // B: the person pastes it (the clipboard of B's desktop); main reads it on the press; the card shows the right facts and no secret.
      b.clipboard.text = a.clipboard.text
      const previewed = await b.core.groupPeople.preview({ mode: "clipboard" })
      if (previewed.status !== "ready") throw new Error("no preview")
      const card = previewed.preview
      expect(card).toMatchObject({ group: { name: "Two people", history: "from_join", peopleCount: 1, agentCount: 1 }, note: "welcome", alreadyMember: false })
      expect(card.people[0]!.agents.map((x) => x.name)).toEqual(["Alpha"])
      expect(JSON.stringify(card)).not.toMatch(/vxgi1_|certPin|127\.0\.0\.1|eng_|"token"/u)
      expect(card.engines[0]!.myAgents.map((x) => x.agent.agentId)).toContain(b.agent.agentId)
      const joined = await b.core.groupPeople.accept(card.handle, { botId: "voxloom", agents: [b.agent], asHumanOnly: false })
      expect(joined.groupId).toBe(gid)

      // Both merged views show the group and its two people.
      await until(async () => (await b.core.groups.list()).some((row) => row.groupId === gid), 60_000, "B lists the group")
      await until(async () => (await a.core.groupPeople.people("voxloom", gid)).length === 2, 60_000, "A sees two people")
      const peopleB = await b.core.groupPeople.people("voxloom", gid)
      expect(peopleB.map((p) => [p.you, p.agents.map((x) => x.name)])).toEqual(expect.arrayContaining([[true, ["Beta"]], [false, ["Alpha"]]]))
      expect(JSON.stringify(peopleB.map((p) => p.handle))).not.toContain(a.agent.ownerAccountId) // a person is an opaque handle; an Agent ref (needed to mention it) carries its owner id, as in every group view
      expect((await b.core.groups.get("voxloom", gid)).people).toMatchObject({ multiPerson: true, myRole: "member" })

      // A mentions B's Agent: it runs on B's engine; its reply is in both logs.
      await until(async () => (await a.core.groups.get("voxloom", gid)).members.some((m) => m.kind === "agent" && m.name === "Beta"), 60_000, "Beta in A's members")
      await a.core.groups.post("voxloom", gid, { eventId: "fb-people-0001", text: "@Beta hello across people", mentions: [b.agent] })
      await until(async () => (await replies(a, gid, b.agent)).length === 1 && (await replies(b, gid, b.agent)).length === 1, 180_000, "Beta's reply on both desktops")

      // B appears offline: A's view says so, and a mention ends at once owner_offline (nothing ran on B's model).
      await b.core.presence.setAppearOffline(true)
      const stateOf = async () => (await a.core.groupPeople.people("voxloom", gid)).find((p) => !p.you)?.presence
      await until(async () => (await stateOf()) === "offline", 60_000, "B offline in A's view")
      const requestsBefore = b.model.requests
      await a.core.groups.post("voxloom", gid, { eventId: "fb-people-0002", text: "@Beta are you there", mentions: [b.agent] })
      await until(async () => (await outcomes(a, gid)).some((o) => o.reason === "owner_offline"), 60_000, "owner_offline")
      expect(b.model.requests).toBe(requestsBefore)

      // B is back, sets "ask me first": the next reply is held as a draft, approved, and posted.
      await b.core.presence.setAppearOffline(false)
      b.core.presence.used(); await b.core.presence.beat()
      await until(async () => (await stateOf()) === "online", 60_000, "B online again")
      const controls = await b.core.groupPeople.setControls("voxloom", gid, b.agent, { reply: "ask_me", muted: false, dailyRuns: 100, dailyRunsFromOthers: 40, files: "images_only" })
      expect(controls.controls.reply).toBe("ask_me")
      const repliesBefore = (await replies(b, gid, b.agent)).length
      await a.core.groups.post("voxloom", gid, { eventId: "fb-people-0003", text: "@Beta please answer", mentions: [b.agent] })
      await until(async () => (await b.core.groupPeople.drafts("voxloom", gid, b.agent)).length === 1, 180_000, "a held draft")
      expect((await replies(a, gid, b.agent)).length).toBe(repliesBefore)
      const [draft] = await b.core.groupPeople.drafts("voxloom", gid, b.agent)
      expect(draft!.text.length).toBeGreaterThan(0)
      expect(await b.core.groupPeople.decideDraft("voxloom", gid, b.agent, draft!.grantSeq, "approve")).toEqual({ state: "approved" })
      await until(async () => (await replies(a, gid, b.agent)).length === repliesBefore + 1 && (await replies(b, gid, b.agent)).length === repliesBefore + 1, 120_000, "the approved draft posted on both")

      // A removes B (native confirmation first): B's view goes read-only.
      const bob = (await a.core.groupPeople.people("voxloom", gid)).find((p) => !p.you)!
      const removed = await a.core.groupPeople.removePerson("voxloom", gid, bob.handle)
      expect(removed.note.length).toBeGreaterThan(0)
      expect(a.removals).toHaveLength(1) // the native confirmation of A's desktop was asked, with the sentence that history cannot be recalled
      expect(a.removals[0]).toContain("cannot be recalled")
      // B's desktop: the link closed, the copy is read-only with the words, and it is still readable.
      await until(async () => (await b.core.groups.get("voxloom", gid)).people.closed === "removed", 90_000, "B's link to close")
      expect((await b.core.groups.history("voxloom", gid, { limit: 50 })).events.length).toBeGreaterThan(0)
    } finally {
      a.model.stop(); b.model.stop()
      await Promise.all([a.core.stop(), b.core.stop()])
    }
  }, 900_000)
})

async function until(check: () => Promise<boolean>, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms
  while (!(await check().catch(() => false))) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
