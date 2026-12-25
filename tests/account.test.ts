// Signing in to an account server: what is asked, what is kept, what is sent where; and this computer as that server.
import { afterAll, afterEach, describe, expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { AccountHost } from "../src/main/account-host.ts"
import { AccountService, computerIdOf } from "../src/main/account.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { ComputersService } from "../src/main/computers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { SecureInput } from "../src/main/secure-input.ts"
import { addressMoved, parseSignInCode, SignInCodes } from "../src/main/sign-in-code.ts"
import { memorySettingsIo, SettingsStore } from "../src/main/settings.ts"
import { parseAccountServer } from "../src/shared/account-server.ts"
import { CHANNELS, parsers } from "../src/shared/ipc.ts"
import type { AccountHostView, SecureEndedView } from "../src/shared/model.ts"
import { cleanup, script, tempDir, waitFor } from "./helpers.ts"

afterAll(cleanup)
const stops: Array<() => void> = []
afterEach(() => { for (const stop of stops.splice(0)) stop() })
const SERVER = "11111111-1111-4111-8111-111111111111", DAY = 24 * 3_600_000
const tokenOf = (n: number): string => `vlu_${String(n).padStart(43, "a")}`

/** The part of an account server the app talks to. */
function accountServer() {
  const state = { serverId: SERVER, registration: "closed", codes: true, code: "04106105", used: null as string | null, password: "right-password", valid: new Set<string>(), made: 0, days: 14, seen: [] as string[], bodies: [] as Record<string, unknown>[], redirect: null as string | null }
  const issue = () => { const token = tokenOf(state.made += 1); state.valid.add(token); return { token, expiresAt: Date.now() + state.days * DAY } }
  const server: ReturnType<typeof Bun.serve> = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    const path = new URL(request.url).pathname, token = request.headers.get("authorization")?.slice(7) ?? null
    state.seen.push(`${request.method} ${path}${token === null ? "" : " +token"}`)
    if (state.redirect !== null) return Response.redirect(state.redirect, 307)
    if (path === "/api/auth/v1/server") return Response.json({ serverId: state.serverId, name: "Studio", registration: state.registration, ...(state.codes ? { codes: true } : {}) })
    if (path.startsWith("/api/auth/v1/codes/")) return Response.json(state.used === null ? { state: "open" } : { state: "used", computer: state.used })
    if (path === "/api/auth/v1/devices") {
      const body = await request.json() as Record<string, unknown>
      state.bodies.push(body)
      if (body.code !== undefined) {
        if (body.code !== state.code) return Response.json({ code: "code_invalid", message: "no" }, { status: 403 })
        state.used = (body.computer as { name: string }).name
        return Response.json({ user: { userId: "user-ann", username: "ann" }, computerId: (body.computer as { id: string }).id, ...issue() })
      }
      if (body.password !== state.password) return Response.json({ code: "unauthorized", message: "no" }, { status: 401 })
      return Response.json({ user: { userId: `user-${body.username}`, username: body.username }, computerId: (body.computer as { id: string }).id, ...issue() })
    }
    if (token === null || !state.valid.has(token)) return Response.json({ code: "unauthorized", message: "no" }, { status: 401 })
    if (path === "/api/auth/v1/codes") return Response.json({ id: SERVER, code: `http://127.0.0.1:${server.port}/#0410-6105`, expiresAt: Date.now() + 600_000 }, { status: 201 })
    if (path === "/api/auth/v1/devices/renew") { state.days = 14; return Response.json(issue()) }
    if (path === "/api/auth/v1/devices/current") { if (request.method === "PATCH") { state.bodies.push(await request.json() as Record<string, unknown>); return Response.json({}) } state.valid.delete(token); return new Response(null, { status: 204 }) }
    if (path === "/api/agent/v1/meta") return Response.json({ apiMajor: 1, revision: 4, capabilities: {} })
    return Response.json({ code: "not_found", message: "no" }, { status: 404 })
  } })
  stops.push(() => { void server.stop(true) })
  return { state, origin: `http://127.0.0.1:${server.port}` }
}

function world(settings: object = {}, over: { secureStorage?: boolean; defaultServer?: string; dir?: string; io?: ReturnType<typeof memorySettingsIo> } = {}) {
  const dir = over.dir ?? tempDir(), io = over.io ?? memorySettingsIo(JSON.stringify(settings))
  const store = new SettingsStore(io), registry = new BackendRegistry([])
  const keys = new BotKeyStore(join(dir, "bot-keys.json"), { isEncryptionAvailable: () => over.secureStorage !== false, encryptString: (text) => Buffer.from([...text].reverse().join("")), decryptString: (data) => [...data.toString()].reverse().join("") })
  const ended: SecureEndedView[] = []
  const secure = new SecureInput({ registry, shell: { show: () => undefined, close: () => undefined, ended: (view) => { ended.push(view) } }, afterModelAdded: async () => ({ restart: "none", message: "" }) as never })
  const account = new AccountService({ store, registry, runs: { stopBot: () => undefined }, keys, secure, computerDir: join(dir, "computer"), name: "Laptop", onChange: () => undefined, pollMs: 25, retryMs: 25, ...(over.defaultServer === undefined ? {} : { defaultServer: over.defaultServer }) })
  account.start()
  stops.push(() => account.stop())
  const answer = async (values: Record<string, string>) => await secure.submit(secure.view()!.requestId, values)
  return { dir, io, store, registry, keys, secure, account, ended, answer }
}

describe("AccountService", () => {
  test("a sign-in makes the account the main computer; the password and the token stay out of the settings and the page", async () => {
    const s = accountServer(), w = world({}, { defaultServer: s.origin })
    expect(await w.account.signIn({ username: "ann" })).toEqual({ status: "opened" })
    expect(w.secure.view()).toMatchObject({ purpose: "account", fields: [{ name: "password", secret: true }] })
    expect(w.secure.view()!.summary).toContain(s.origin)
    await expect(w.answer({ password: "wrong-password" })).rejects.toMatchObject({ message: "用户名或密码不对。" })
    expect(w.account.view()).toBeUndefined()
    expect(await w.answer({ password: s.state.password })).toEqual({ status: "done" })
    expect(w.ended).toMatchObject([{ botId: "flybots-account", status: "applied" }])
    const id = `home-${SERVER}`
    expect(w.account.view()).toEqual({ botId: id, origin: s.origin, serverName: "Studio", username: "ann" })
    expect(w.store.read()).toMatchObject({ homeBotId: id, account: { id, computerId: computerIdOf(join(w.dir, "computer")) } })
    expect(s.state.bodies.at(-1)).toMatchObject({ username: "ann", computer: { id: computerIdOf(join(w.dir, "computer")), name: "Laptop" } })
    const files = `${w.io.read()}${readFileSync(join(w.dir, "bot-keys.json"), "utf8")}${JSON.stringify([w.account.view(), w.ended])}`
    for (const secret of [s.state.password, tokenOf(1)]) expect(files).not.toContain(secret)
    expect(await (await w.registry.get(id)!.backend()).meta()).toMatchObject({ revision: 4 })
    // The next start uses what was kept.
    w.account.stop()
    const again = world({}, { dir: w.dir, io: w.io })
    await waitFor(() => again.account.current?.token === tokenOf(1), 2_000, "the kept sign-in")
    // Signing out ends it there too, and this computer is the main one again.
    await again.account.signOut()
    expect(s.state.valid.size).toBe(0)
    expect(again.store.read()).toMatchObject({ servers: [] })
    expect([again.store.read().account, again.store.read().homeBotId, again.keys.has(id), again.registry.has(id)]).toEqual([undefined, undefined, false, false])
  })

  test("the server may get another address: signing in once more there keeps the account, its choices and its conversations", async () => {
    const old = accountServer(), next = accountServer(), w = world({}, { defaultServer: old.origin }), id = `home-${SERVER}`
    await w.account.signIn({ username: "ann" })
    await w.answer({ password: old.state.password })
    w.store.update((raw) => { raw.computerAccess = id })
    old.state.valid.clear()
    await w.account.signIn({ origin: next.origin, username: "ann" })
    await w.answer({ password: next.state.password })
    expect(w.account.view()).toMatchObject({ botId: id, origin: next.origin })
    expect(w.store.read()).toMatchObject({ homeBotId: id, computerAccess: id })
  })

  test("the sign-in never goes to another server at the same address, nor along a redirect", async () => {
    const s = accountServer(), w = world({}, { defaultServer: s.origin })
    await w.account.signIn({ username: "ann" })
    await w.answer({ password: s.state.password })
    s.state.serverId = "22222222-2222-4222-8222-222222222222"
    await waitFor(() => w.account.current?.sidecar.view.state === "failed", 2_000, "the other server to be noticed")
    s.state.seen.length = 0
    await Bun.sleep(80)
    expect(s.state.seen.length).toBeGreaterThan(0)
    expect(s.state.seen.filter((line) => line.includes("+token"))).toEqual([])
    expect(w.account.current!.token).toBeNull()
    await expect(w.registry.get(`home-${SERVER}`)!.backend()).rejects.toThrow()
    s.state.serverId = SERVER
    await waitFor(() => w.account.current?.token === tokenOf(1), 2_000, "the right server")
    const other = accountServer()
    s.state.redirect = other.origin
    await waitFor(() => w.account.current?.sidecar.view.state === "starting", 2_000, "the redirect to be refused")
    expect(other.state.seen).toEqual([])
  })

  test("a sign-in is renewed in time, and one that ended says so", async () => {
    const s = accountServer(), w = world({}, { defaultServer: s.origin })
    s.state.days = 3
    await w.account.signIn({ username: "ann" })
    await w.answer({ password: s.state.password })
    await waitFor(() => w.account.current?.token === tokenOf(2), 2_000, "the renewed sign-in")
    s.state.valid.clear()
    await waitFor(() => w.account.current?.keys.login === "not_logged_in", 2_000, "the end of the sign-in")
    expect((await w.registry.get(`home-${SERVER}`)!.describe()).problem).toContain("重新登录")
    // Signing in again keeps the choice of this computer.
    w.store.update((raw) => { raw.computerAccess = `home-${SERVER}` })
    await w.account.signIn({ username: "ann" })
    await w.answer({ password: s.state.password })
    expect(w.store.read().computerAccess).toBe(`home-${SERVER}`)
    // Somebody else on the same server is not given it.
    await w.account.signIn({ username: "bob" })
    await w.answer({ password: s.state.password })
    expect(w.store.read()).toMatchObject({ account: { username: "bob" } })
    expect(w.store.read().computerAccess).toBeUndefined()
    expect([...s.state.valid]).toEqual([w.account.current!.token!])
  })

  test("nothing is asked without a server, a keyring or, for a new account, a server that takes them", async () => {
    const s = accountServer()
    await expect(world().account.signIn({ username: "ann" })).rejects.toThrow("服务器地址")
    await expect(world({}, { defaultServer: s.origin, secureStorage: false }).account.signIn({ username: "ann" })).rejects.toMatchObject({ code: "unavailable" })
    const w = world({}, { defaultServer: s.origin })
    await expect(w.account.signIn({ username: "ann", register: true })).rejects.toThrow("不开放注册")
    s.state.registration = "code"
    await w.account.signIn({ username: "ann", register: true })
    expect(w.secure.view()!.fields.map(({ name }) => name)).toEqual(["password", "code"])
    await w.answer({ password: s.state.password, code: " vli_x " })
    expect(s.state.bodies.at(-1)).toMatchObject({ register: { code: "vli_x" } })
    await expect(world({}, { defaultServer: "http://127.0.0.1:9" }).account.signIn({ username: "ann" })).rejects.toThrow("连不上")
  })
})

test("over an account the agent gets its sign-in on standard input, and a renewed one without a restart", async () => {
  const dir = tempDir(), log = join(dir, "args"), input = join(dir, "input"), SELF = "pc-aaaaaaaaaaaaaaaa"
  const binary = script(dir, "voxloom", [`echo "$*" >> ${log}`, `echo '{"event":"starting","id":"${SELF}"}'`, `echo '{"event":"connected"}'`, `cat > ${input}`].join("\n"))
  const store = new SettingsStore(memorySettingsIo(JSON.stringify({ account: { id: `home-${SERVER}`, serverId: SERVER, origin: "https://bots.example.com", name: "Studio", username: "ann", computerId: SELF }, homeBotId: `home-${SERVER}` })))
  const state = { token: tokenOf(1) as string | null, ended: 0 }
  const backend = { meta: async () => ({ capabilities: { computers: true } }), computers: async () => ({ main: { name: "m", platform: "linux" }, computers: [{ id: SELF, name: "Laptop", platform: "linux", connected: false, access: false, signedIn: true, lastSeenAt: 5 }] }) }
  const service = new ComputersService({
    store, registry: { call: async (_id: string, fn: (value: never) => unknown) => await fn(backend as never) } as never,
    home: () => ({ botId: `home-${SERVER}`, name: "Studio", host: "bots.example.com", sidecar: { view: { state: "attached" }, cliCommand: () => null, isThisComputer: async () => false }, account: { origin: "https://bots.example.com", computerId: SELF, token: state.token, endAccess: async () => { state.ended += 1 } } }),
    binary: () => binary, dataDir: join(dir, "computer"), env: { PATH: "/usr/bin:/bin" }, name: "Laptop", desktop: { confirmComputerAccess: async () => true }, onChange: () => undefined, pollMs: 30, retryMs: 30,
  })
  stops.push(() => service.stop())
  service.start()
  await waitFor(() => service.view() !== undefined, 2_000, "the list")
  // Signed in, but the Agent is not let in: a message works on the main computer.
  expect(service.view()).toMatchObject({ self: { state: "off" }, selfId: SELF, current: null, computers: [{ id: SELF, access: false, signedIn: true, lastSeenAt: 5 }] })
  await service.setAccess(true)
  await waitFor(() => existsSync(input) && readFileSync(input, "utf8") === `${tokenOf(1)}\n`, 2_000, "the sign-in")
  expect(readFileSync(log, "utf8").trim()).toBe(`--data-dir ${join(dir, "computer")} computer-agent --name Laptop --exit-with-parent --server https://bots.example.com --id ${SELF}`)
  expect(service.view()!.current).toBe(SELF)
  state.token = tokenOf(2)
  await waitFor(() => readFileSync(input, "utf8") === `${tokenOf(1)}\n${tokenOf(2)}\n`, 2_000, "the renewed one")
  expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1)
  await service.setAccess(false)
  expect(state.ended).toBe(1)
  expect(service.view()).toMatchObject({ self: { state: "off" }, selfId: SELF, current: null })
})

test("on the main computer itself the others appear once there are any, and a run can be sent to one", async () => {
  const STUDIO = "pc-bbbbbbbbbbbbbbbb", told: unknown[] = []
  let computers: object[] = []
  const backend = { meta: async () => ({ capabilities: { computers: true } }), computers: async () => ({ main: { name: "m", platform: "linux" }, computers }), setConversationComputer: async (...args: unknown[]) => { told.push(args) } }
  const service = new ComputersService({
    store: new SettingsStore(memorySettingsIo()), registry: { call: async (_id: string, fn: (value: never) => unknown) => await fn(backend as never) } as never,
    home: () => ({ botId: "voxloom", name: "这台电脑", host: "", local: true, sidecar: { view: { state: "running" }, cliCommand: () => { throw new Error("not used") }, isThisComputer: async () => { throw new Error("not used") } } }),
    binary: () => "/bin/false", dataDir: tempDir(), env: {}, desktop: {}, onChange: () => undefined, pollMs: 30,
  })
  stops.push(() => service.stop())
  service.start()
  await service.beforeRun("voxloom", "c1")
  expect([service.view(), told]).toEqual([undefined, []])
  computers = [{ id: STUDIO, name: "Studio", platform: "darwin", connected: true, access: true, signedIn: true, lastSeenAt: 1 }]
  await waitFor(() => service.view() !== undefined, 2_000, "the list")
  expect(service.view()).toMatchObject({ self: { state: "main" }, current: null, computers: [{ id: STUDIO }] })
  await service.choose(STUDIO)
  await service.beforeRun("voxloom", "c1")
  expect(told).toEqual([["c1", STUDIO]])
  await expect(service.setAccess(true)).rejects.toMatchObject({ code: "unavailable" })
})

test("opening this computer needs a confirmation, restarts the engine, and hands a password over on standard input", async () => {
  const dir = tempDir(), log = join(dir, "log"), input = join(dir, "input")
  const binary = script(dir, "voxloom", [`echo "$*" >> ${log}`, `case "$*" in`, `*password*) cat > ${input}; echo '{}';;`, `*close*) echo '{"open":false,"port":47825,"publicOrigin":null,"username":"owner"}';;`, `*open*) echo '{"open":true,"port":47825,"publicOrigin":"https://bots.example.com"}'; touch ${log}.open;;`, `*) [ -e ${log}.open ] && echo '{"open":true,"port":47825,"publicOrigin":"https://bots.example.com","username":"owner","listening":false}' || echo '{"open":false,"username":"owner"}';;`, "esac"].join("\n"))
  const secure = new SecureInput({ registry: new BackendRegistry([]), shell: { show: () => undefined, close: () => undefined, ended: () => undefined }, afterModelAdded: async () => ({}) as never })
  const state = { confirm: false, asked: [] as string[], restarts: 0, child: true }
  const host = new AccountHost({ secure, lan: () => null, sidecar: { cliCommand: (words) => ({ file: binary, args: [...words] }), childEnv: () => ({ PATH: "/usr/bin:/bin" }), get hasChild() { return state.child } }, desktop: { confirmAccountServer: async ({ origin }) => { state.asked.push(origin); return state.confirm } }, restart: async () => { state.restarts += 1 } })
  expect(await host.read()).toEqual({ origin: null, port: 47_825, username: "owner" })
  await expect(host.open("https://bots.example.com")).rejects.toMatchObject({ code: "not_granted" })
  expect(readFileSync(log, "utf8")).not.toContain("open --origin")
  state.confirm = true
  expect(await host.open("https://bots.example.com")).toEqual({ origin: "https://bots.example.com", port: 47_825, username: "owner", notListening: true })
  expect(state).toMatchObject({ asked: ["https://bots.example.com", "https://bots.example.com"], restarts: 1 })
  expect(await host.password()).toEqual({ status: "opened" })
  const submit = (password: string, again = password) => secure.submit(secure.view()!.requestId, { password, again })
  await expect(submit("long-enough-1", "long-enough-2")).rejects.toThrow("不一样")
  await expect(submit("short")).rejects.toThrow("10")
  expect(await submit("long-enough-1")).toEqual({ status: "done" })
  expect(readFileSync(input, "utf8")).toBe("long-enough-1\n")
  expect(readFileSync(log, "utf8")).not.toContain("long-enough-1")
  state.child = false
  expect(await host.close()).toEqual({ origin: null, port: 47_825, username: "owner", restartNeeded: true })
  expect(state.restarts).toBe(1)
  writeFileSync(binary, "#!/bin/sh\necho 'unknown command' >&2; exit 2\n")
  await expect(host.read()).rejects.toThrow("unknown command")
})

test("a code signs a computer in without an address, a name or a password, and the one that shows it learns who came", async () => {
  const s = accountServer(), laptop = world(), office = world()
  const code = `${s.origin}/#0410-6105`
  await expect(laptop.account.signInWithCode(`${s.origin}/#0000-0000`)).rejects.toThrow("已过期")
  await expect(laptop.account.signInWithCode("R2M0-2501")).rejects.toThrow("不完整")
  expect(laptop.account.view()).toBeUndefined()
  await laptop.account.signInWithCode(code)
  expect(laptop.account.view()).toMatchObject({ origin: s.origin, serverName: "Studio", username: "ann" })
  expect(laptop.store.read().homeBotId).toBe(laptop.account.view()!.botId)
  expect(Object.keys(s.state.bodies.at(-1)!).sort()).toEqual(["code", "computer"])
  expect(laptop.io.read()).not.toContain("vlu_")
  // The signed-in one shows the next code.
  s.state.used = null
  const host = { read: async () => { throw new Error("not asked") }, open: async () => { throw new Error("not asked") }, newCode: async () => { throw new Error("not asked") } }
  const codes = new SignInCodes({ account: laptop.account, host })
  expect(await codes.state()).toEqual({ state: "ended" })
  const shown = await codes.create()
  expect(shown.code).toBe(code)
  expect(shown.qrPixels!.data.length).toBe(shown.qrPixels!.size ** 2 * 4)
  expect(Object.keys(shown).sort()).toEqual(["code", "expiresAt", "qrPixels"])
  expect(await codes.state()).toEqual({ state: "open" })
  await office.account.signInWithCode(shown.code)
  expect(await codes.state()).toEqual({ state: "used", computer: "Laptop" })
  // A server from before there were codes is named as what it is, and is sent nothing.
  s.state.codes = false
  const sent = s.state.bodies.length
  await expect(world().account.signInWithCode(code)).rejects.toThrow("还不支持登录码")
  await expect(codes.create()).rejects.toThrow("还不支持登录码")
  expect(s.state.bodies.length).toBe(sent)
})

test("the computer that keeps the account opens the sign-in when its first code is asked for", async () => {
  const calls: string[] = [], code = "R2M0-2501-081G-819F", id = SERVER, expiresAt = 1
  let view: AccountHostView = { origin: null, port: 47_825 }
  const codes = new SignInCodes({ account: { current: undefined, newCode: async () => ({}) }, host: {
    read: async () => view, newCode: async () => { calls.push("code"); return { id, code, expiresAt } },
    open: async (origin) => { calls.push(`open ${origin}`); return view = { origin, port: 47_825 } },
  } })
  await expect(codes.create()).rejects.toThrow("局域网")
  view = { ...view, suggested: "http://192.168.1.20:47825" }
  expect(await codes.create()).toMatchObject({ code, expiresAt })
  expect(await codes.create()).toMatchObject({ code })
  expect(calls).toEqual(["open http://192.168.1.20:47825", "code", "code"])
  view = { ...view, notListening: true }
  await expect(codes.create()).rejects.toThrow("47825")
  expect(addressMoved("http://192.168.1.20:47825", ["192.168.1.20"])).toBe(false)
  expect(addressMoved("http://192.168.1.20:47825", ["192.168.1.31"])).toBe(true)
  for (const origin of ["http://mac.local:47825", "https://bots.example.com"]) expect(addressMoved(origin, [])).toBe(false)
})

test("a code is read however it is typed, and one with a wrong character is refused before anything is sent", () => {
  // The vector that voxloom and the phone check too.
  const lan = { origin: "http://192.168.1.20:47825", secret: "04106105" }
  expect(["R2M0-2501-081G-819F", " r2mo 25oi o8lg 819f\n", "R2M02501081G819F"].map(parseSignInCode)).toEqual([lan, lan, lan])
  expect(parseSignInCode("https://bots.example.com/#0410-6105")).toEqual({ origin: "https://bots.example.com", secret: "04106105" })
  for (const bad of ["", "R2M0-2501-081G-819G", "R2M0-2501-081G", "R2M0-2501-081G-819U", "http://8.8.8.8/#0410-6105", "https://x.com/#0410", "https://x.com/path#0410-6105", "https://x.com"]) expect([bad, parseSignInCode(bad)]).toEqual([bad, null])
  expect(parsers[CHANNELS.accountCodeSignIn]({ code: "x" })).toEqual({ code: "x" })
  for (const bad of [{}, { code: " " }, { code: "x".repeat(401) }, { code: "x", origin: "https://x.com" }]) expect(() => parsers[CHANNELS.accountCodeSignIn](bad)).toThrow()
})

test("addresses and payloads", () => {
  // Plain http is for the internal network; there an address alone is enough.
  expect(["http://192.168.1.20:47825", "http://30.21.0.4:47825/", "http://bots.local:47825", "http://bots:8080", "192.168.1.20", "10.0.0.5:8080", "https://10.0.0.5"].map(parseAccountServer))
    .toEqual(["http://192.168.1.20:47825", "http://30.21.0.4:47825", "http://bots.local:47825", "http://bots:8080", "http://192.168.1.20:47825", "http://10.0.0.5:8080", "https://10.0.0.5"])
  for (const bad of ["http://8.8.8.8", "http://172.32.0.1", "http://10.example.com", "http://169.254.169.254", "http://[2001:db8::1]"]) expect(parseAccountServer(bad)).toBeNull()
  expect([" bots.example.com ", "https://bots.example.com/", "https://bots.example.com:8443", "http://127.0.0.1:47822"].map(parseAccountServer)).toEqual(["https://bots.example.com", "https://bots.example.com", "https://bots.example.com:8443", "http://127.0.0.1:47822"])
  for (const bad of ["http://bots.example.com", "https://a:b@bots.example.com", "https://bots.example.com/x", "ftp://bots.example.com", "", 3]) expect(parseAccountServer(bad)).toBeNull()
  expect(parsers[CHANNELS.accountSignIn]({ origin: "bots.example.com", username: "ann" })).toEqual({ origin: "https://bots.example.com", username: "ann" })
  for (const bad of [{ username: "" }, { username: "a b" }, { origin: "http://x.example", username: "ann" }, { username: "ann", password: "x" }]) expect(() => parsers[CHANNELS.accountSignIn](bad)).toThrow()
  expect(() => parsers[CHANNELS.accountHostOpen]({ origin: "http://x.example" })).toThrow()
})
