// Teams in the main process: a team code stays there, an invitation carries what the other person needs, and a team on another server is
// joined through its own sign-in beside the person's account.
import { afterAll, afterEach, describe, expect, test } from "bun:test"
import { join } from "node:path"
import { AgentApiError, type AgentBackend, type TeamCodeView, type TeamView } from "../vendor/voxloom-agent-client/src/index.ts"
import { AccountService } from "../src/main/account.ts"
import { hintKindOf } from "../src/main/account-events.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { SecureInput } from "../src/main/secure-input.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { teamInvitation, Teams } from "../src/main/teams.ts"
import { CHANNELS, CHANNEL_SURFACES, parseAccountHint, parsers } from "../src/shared/ipc.ts"
import type { AccountHostView } from "../src/shared/model.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"

afterAll(cleanup)
const stops: Array<() => void> = []
afterEach(() => { for (const stop of stops.splice(0)) stop() })

const CODE = `vxt1_${"a".repeat(32)}`, NEXT = `vxt1_${"b".repeat(32)}`, TEAM = "tm_00000001"
const code = (value: string, extra: Partial<TeamCodeView> = {}): TeamCodeView => ({ codeId: `tc_${value.slice(5, 13)}`, code: value, createdAt: 1, expiresAt: 9_000, maxUses: 20, uses: 3, state: "open", ...extra }) as TeamCodeView
const team = (extra: Partial<TeamView> = {}): TeamView => ({
  teamId: TEAM, name: "Studio\u0007", description: "", role: "owner", createdAt: 1, updatedAt: 1,
  members: [{ accountId: "me", name: "Me", role: "owner", you: true, joinedAt: 1 }, { accountId: "ann", name: "Ann", role: "member", you: false, joinedAt: 2 }],
  bots: [
    { ownerAccountId: "me", ownerName: "Me", agentId: "mine", name: "Mine", description: "", dailyRuns: 40, usedToday: 9, yours: true },
    { ownerAccountId: "ann", ownerName: "Ann", agentId: "hers", name: "Hers", description: "", dailyRuns: 5, usedToday: 7, yours: false },
  ], ...extra,
}) as TeamView

function harness(options: { clipboard?: string; host?: Partial<AccountHostView>; code?: TeamCodeView | null; confirm?: boolean; backend?: Partial<AgentBackend> } = {}) {
  const calls: string[] = [], copied: string[] = [], asked: string[] = []
  const backend = {
    listTeams: async () => [team()],
    teamCode: async () => options.code === undefined ? code(CODE) : options.code,
    resetTeamCode: async () => { calls.push("reset"); return code(NEXT, { uses: 0 }) },
    previewTeam: async (value: string) => { if (value !== CODE) throw new AgentApiError("not_found", "raw", 404, "code_invalid"); return { teamId: TEAM, name: "Studio", description: "", ownerName: "Ann", memberCount: 2, joined: false } },
    joinTeam: async (value: string) => { calls.push(`join ${value}`); return team({ role: "member" }) },
    deleteTeam: async () => { calls.push("delete") }, leaveTeam: async () => { calls.push("leave") },
    removeTeamMembersByCode: async (_: string, id: string) => { calls.push(`remove ${id}`); return { team: team(), removed: 2 } },
    ...options.backend,
  } as unknown as AgentBackend
  const teams = new Teams({
    registry: { call: async (_: string, fn: (value: AgentBackend) => Promise<unknown>) => await fn(backend), features: async () => ({ teams: true }) } as never,
    clipboard: { readText: async () => options.clipboard ?? "", writeText: async (text) => { copied.push(text) } }, localBotId: "voxloom",
    account: { current: undefined } as never, visit: { current: undefined, signIn: async () => ({ status: "opened" }), signOut: async () => undefined } as never,
    host: async () => ({ origin: null, port: 47_825, ...options.host }),
    confirm: async (input) => { asked.push(input.title); return options.confirm ?? true },
  })
  stops.push(() => teams.dispose())
  return { teams, calls, copied, asked }
}

describe("teams in the main process", () => {
  test("a team is names and numbers, and only other people's requests are counted", async () => {
    const view = await harness().teams.list()
    expect(view.places).toEqual([{ botId: "voxloom", name: "这台电脑", host: null, username: null, visit: false, problem: null, opens: "voxloom" }])
    expect(view.teams[0]).toMatchObject({ botId: "voxloom", name: "Studio", role: "owner" })
    expect(view.teams[0]!.bots.map((bot) => bot.remaining)).toEqual([null, 0])
  })

  test("the invitation is copied with the server's address; the code is not in the answer", async () => {
    const { teams, copied, calls } = harness({ host: { origin: "https://studio.example" } })
    const answer = await teams.copyCode("voxloom", TEAM, false)
    expect(copied).toEqual([teamInvitation("Studio", CODE, "https://studio.example")])
    expect(answer).toEqual({ info: { codeId: "tc_aaaaaaaa", expiresAt: 9_000, uses: 3, maxUses: 20, state: "open" }, notice: null })
    expect(JSON.stringify([answer, await teams.code("voxloom", TEAM), await teams.list()])).not.toContain("vxt1_")
    expect(calls).toEqual([])
  })

  test("what keeps others from joining is said; a code that no longer works is replaced", async () => {
    const closed = await harness().teams.copyCode("voxloom", TEAM, false)
    expect((closed as { notice: string }).notice).toContain("开放登录")
    const none = await harness({ host: { origin: "https://studio.example", noNewAccounts: true } }).teams.copyCode("voxloom", TEAM, false)
    expect((none as { notice: string }).notice).toContain("不接受新账号")
    for (const old of [null, code(CODE, { state: "expired" } as Partial<TeamCodeView>)]) {
      const { teams, copied, asked } = harness({ code: old })
      await teams.copyCode("voxloom", TEAM, false)
      expect(copied[0]).toContain(NEXT)
      expect(asked).toEqual([])
    }
  })

  test("resetting, leaving and removing ask first", async () => {
    const no = harness({ confirm: false })
    expect(await no.teams.copyCode("voxloom", TEAM, true)).toEqual({ cancelled: true })
    expect(await no.teams.leave("voxloom", TEAM)).toEqual({ cancelled: true })
    expect(await no.teams.revokeCode("voxloom", TEAM)).toEqual({ cancelled: true })
    expect(await no.teams.removeMember("voxloom", TEAM, "ann")).toEqual({ cancelled: true })
    expect([no.calls, no.copied]).toEqual([[], []])
    const yes = harness()
    await yes.teams.leave("voxloom", TEAM)
    expect(await yes.teams.revokeCode("voxloom", TEAM)).toMatchObject({ removed: 2 })
    expect(yes.calls).toEqual(["delete", "reset", "remove tc_aaaaaaaa"])
  })

  test("a pasted invitation is a handle, used once", async () => {
    const { teams, calls } = harness({ clipboard: `hi ${teamInvitation("Studio", CODE, null)}` })
    const found = await teams.read()
    expect(found).toMatchObject({ status: "ready", name: "Studio", ownerName: "Ann", memberCount: 2, joined: false })
    const { handle } = found as { handle: string }
    expect(JSON.stringify(found)).not.toContain(CODE)
    expect((await teams.join(handle)).joined).toBe(TEAM)
    expect(calls).toEqual([`join ${CODE}`])
    await expect(teams.join(handle)).rejects.toThrow("重新读取")
    expect(await harness({ clipboard: "nothing" }).teams.read()).toMatchObject({ status: "empty" })
    await expect(harness({ clipboard: NEXT }).teams.read()).rejects.toThrow("整段文字")
  })

  test("an invitation to this computer's own address needs no sign-in, another one does", async () => {
    const own = harness({ clipboard: teamInvitation("Studio", CODE, "https://studio.example"), host: { origin: "https://studio.example" } })
    expect((await own.teams.read()).status).toBe("ready")
    const far = await harness({ clipboard: teamInvitation("Studio", CODE, "https://studio.example") }).teams.read()
    expect(far).toMatchObject({ status: "elsewhere", host: "studio.example" })
  })

  test("only VoxLooms with teams can be named", async () => {
    await expect(harness().teams.code("some-other-bot", TEAM)).rejects.toThrow("不在")
    await expect(harness().teams.askBot("some-other-bot", TEAM, { ownerAccountId: "a", agentId: "b" }, { message: "x" })).rejects.toThrow("不在")
  })

  test("a team's bot is asked over A2A inside the team route, and its refusals are in words", async () => {
    const sent: Record<string, unknown>[] = []
    const { teams } = harness({ backend: { teamBotRpc: async (_team: string, agent: unknown, body: Record<string, unknown>) => {
      sent.push({ agent, method: body.method })
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { task: { id: "t1", contextId: "c1", status: { state: "TASK_STATE_COMPLETED" }, artifacts: [{ artifactId: "a", parts: [{ text: "hello" }] }] } } })
    } } as unknown as Partial<AgentBackend> })
    const agent = { ownerAccountId: "ann", agentId: "hers" }
    expect(await teams.askBot("voxloom", TEAM, agent, { message: "hi", conversationId: "team-1" })).toMatchObject({ status: "completed", answer: "hello", conversationId: "team-1" })
    expect(sent[0]!.agent).toEqual(agent)
    const spent = harness({ backend: { teamBotRpc: async () => { throw new AgentApiError("rate_limited", "raw", 429, "budget_exceeded") } } as unknown as Partial<AgentBackend> })
    await expect(spent.teams.askBot("voxloom", TEAM, agent, { message: "hi" })).rejects.toMatchObject({ message: expect.stringMatching(/^这个 bot 今天的次数已用完/u) })
  })

  test("the page's side: the chat window only, checked payloads, and a hint of its own", () => {
    const channels = Object.entries(CHANNELS).filter(([name]) => name.startsWith("teams")).map(([, channel]) => channel)
    expect(channels).toHaveLength(16)
    for (const channel of channels) expect(CHANNEL_SURFACES[channel]).toEqual(CHANNEL_SURFACES[CHANNELS.contactsList])
    expect(parsers[CHANNELS.teamsCreate]({ botId: "voxloom", name: " Studio ", description: "" })).toEqual({ botId: "voxloom", name: "Studio" })
    expect(() => parsers[CHANNELS.teamsCreate]({ botId: "voxloom", name: "a\nb" })).toThrow()
    expect(() => parsers[CHANNELS.teamsLeave]({ botId: "voxloom", teamId: "../x" })).toThrow()
    expect(() => parsers[CHANNELS.teamsJoin]({ handle: CODE, code: CODE })).toThrow()
    expect(() => parsers[CHANNELS.teamsBotOpen]({ botId: "voxloom", teamId: TEAM, agentId: "a", dailyRuns: 0 })).toThrow()
    expect(hintKindOf({ type: "team.changed", seq: 1 })).toBe("teams")
    expect(parseAccountHint({ botId: "voxloom", kind: "teams" })).toEqual({ botId: "voxloom", kind: "teams" })
  })
})

const SERVER = "22222222-2222-4222-8222-222222222222"
function visitedServer() {
  const seen: { registration?: Record<string, unknown>; joined?: unknown } = {}
  const token = `vlu_${"t".repeat(43)}`
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/api/auth/v1/server") return Response.json({ serverId: SERVER, name: "Ann's Mac", registration: "code" })
    if (path === "/api/auth/v1/devices") {
      seen.registration = await request.json() as Record<string, unknown>
      return Response.json({ user: { userId: "user-bo", username: "bo" }, computerId: (seen.registration.computer as { id: string }).id, token, expiresAt: Date.now() + 30 * 86_400_000, visitor: true })
    }
    if (request.headers.get("authorization") !== `Bearer ${token}`) return Response.json({ code: "unauthorized", message: "no" }, { status: 401 })
    if (path === "/api/auth/v1/devices/current") return new Response(null, { status: 204 })
    if (path === "/api/agent/v1/meta") return Response.json({ apiMajor: 1, revision: 4, capabilities: { teams: true, accountEvents: true, visitor: true } })
    if (path === "/api/agent/v1/teams/join") { seen.joined = await request.json(); return Response.json({ team: team({ role: "member" }) }) }
    if (path === "/api/agent/v1/teams") return Response.json({ teams: [team({ role: "member" })] })
    return Response.json({ code: "not_found", message: "no" }, { status: 404 })
  } })
  stops.push(() => { void server.stop(true) })
  return { seen, origin: `http://127.0.0.1:${server.port}` }
}

function signedOut(slot: "account" | "visit") {
  const dir = tempDir(), store = new SettingsStore(memorySettingsIo("{}")), registry = new BackendRegistry([])
  const keys = new BotKeyStore(join(dir, "bot-keys.json"), { isEncryptionAvailable: () => true, encryptString: (text) => Buffer.from(text).reverse(), decryptString: (data) => Buffer.from(data).reverse().toString() })
  const secure = new SecureInput({ registry, shell: { show: () => undefined, close: () => undefined, ended: () => undefined }, afterModelAdded: async () => ({ restart: "none", message: "" }) as never })
  const service = new AccountService({ slot, store, registry, runs: { stopBot: () => undefined }, keys, secure, computerDir: join(dir, "computer"), name: "Laptop", onChange: () => undefined, pollMs: 25, retryMs: 25 })
  service.start()
  stops.push(() => service.stop())
  return { store, registry, secure, service }
}

describe("a server used only for its teams", () => {
  test("the team code makes the account, the team is joined, and the bots stay as they were", async () => {
    const { origin, seen } = visitedServer(), { store, registry, secure, service } = signedOut("visit")
    const teams = new Teams({ registry, clipboard: { readText: async () => teamInvitation("Studio", CODE, origin) }, localBotId: "voxloom", account: { current: undefined } as never, visit: service, host: async () => ({ origin: null, port: 1 }) })
    stops.push(() => teams.dispose())
    const found = await teams.read() as { status: string; handle: string }
    expect(found.status).toBe("elsewhere")
    expect(await teams.signIn(found.handle, { username: "bo", register: true })).toEqual({ status: "opened" })
    const shown = secure.view()!
    expect(JSON.stringify(shown)).not.toContain(CODE)
    await secure.submit(shown.requestId, Object.fromEntries(shown.fields.map((field) => [field.name, "long-password-1"])))
    await waitFor(() => seen.joined !== undefined)
    expect(seen.registration).toMatchObject({ username: "bo", register: { code: CODE } })
    expect(seen.joined).toEqual({ code: CODE })
    await waitFor(() => service.current !== undefined)
    const bots = await registry.describeAll()
    expect(bots).toEqual([])
    expect(store.read().homeBotId).toBeUndefined()
    const view = await teams.list()
    expect(view.places.at(-1)).toMatchObject({ username: "bo", visit: true, problem: null })
    expect(view.teams).toHaveLength(1)
    await teams.disconnect()
    expect(service.current).toBeUndefined()
  })

  test("a visitor's account is refused as the person's own account", async () => {
    const { origin } = visitedServer(), { secure, service } = signedOut("account")
    await service.signIn({ origin, username: "bo", register: true, code: CODE })
    const shown = secure.view()!
    await expect(secure.submit(shown.requestId, Object.fromEntries(shown.fields.map((field) => [field.name, "long-password-1"])))).rejects.toThrow("访客账号")
    expect(service.current).toBeUndefined()
  })
})
