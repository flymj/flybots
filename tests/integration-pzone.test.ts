// Set both binary paths to exercise the desktop IPC, the PZone A2A listener, and
// the actual stdio tool discovery in VoxLoom. Every process uses a fresh home.
import { afterAll, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { createCore, type Core } from "../src/main/core.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { readBundleFile, writeBundleFile } from "../src/main/bundle-files.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import { fakeSafeStorage } from "./fakes.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"

afterAll(cleanup)

const engine = process.env.FLYBOTS_TEST_VOXLOOM_BIN
const community = process.env.FLYBOTS_TEST_PZONE_BIN

test.skipIf(!engine || !community)("desktop join mounts a real PZone MCP server whose member tools the engine can discover", async () => {
  const dir = tempDir()
  const pzone = realpathSync(community!)
  const home = join(dir, "home")
  mkdirSync(home)
  const env = { HOME: home, PATH: process.env.PATH, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }
  const dataDir = join(dir, "engine")
  const processPzone = spawn(pzone, ["serve", "--listen", "127.0.0.1:0", "--data-dir", join(dir, "plaza")],
    { env, stdio: ["ignore", "pipe", "ignore"] })
  const exited = new Promise<void>(resolve => processPzone.once("close", () => resolve()))
  const lines = createInterface({ input: processPzone.stdout })
  let origin: string | undefined
  lines.on("line", line => { origin ??= /^pzone [^ ]+ on (http:\/\/127\.0\.0\.1:\d+)$/u.exec(line)?.[1] })
  let core: Core | undefined
  try {
    await waitFor(() => !!origin, 10_000, "private PZone listener")
    const backupPath = join(dir, "recovery.json")
    const notices: { handle: string; type: string; open(): void }[] = []
    const opened: string[] = []
    let clipboard = ""
    const desktop = (directory: string, keyFile: string) => createCore({
      sidecar: { binSetting: engine!, dataDir: directory, readyTimeoutMs: 60_000, env: { ...env, FLYBOTS_PZONE_URL: origin!, FLYBOTS_PZONE_BIN: pzone } },
      keyStore: new BotKeyStore(join(dir, keyFile), fakeSafeStorage()), appVersion: "test", openExternal(url) { opened.push(url) },
      desktop: { ...noDesktop, showPlazaNotice: (handle, type, open) => { notices.push({ handle, type, open }) }, confirmCloud: async () => true, plazaFiles: {
        chooseSavePath: async () => ({ path: backupPath, exists: existsSync(backupPath) }), chooseOpenPath: async () => backupPath,
        read: readBundleFile, write: writeBundleFile,
      } },
      clipboard: { readText: async () => "", writeText: code => { clipboard = code } },
    })
    core = desktop(dataDir, "bot-keys.json")
    await core.start()
    await waitFor(() => core!.keys.login === "ok", 30_000, "private VoxLoom owner sign-in")
    const backend = await core.registry.get("voxloom")!.backend()
    const agent = (await backend.agents())[0]!
    const target = { ownerAccountId: agent.ownerAccountId, agentId: agent.agentId }
    const selected = { botId: "voxloom", agent: target }
    const context = { sink: { send: () => true }, surface: "main" as const }
    const run = (command: Record<string, unknown>) => core!.handlers[CHANNELS.pzone]({ ...selected, command }, context)
    const joined = await run({ action: "join", handle: "lark", displayName: "Lark" })
    if (!joined.ok) throw new Error(joined.error.message)
    expect(joined.value).toMatchObject({ handle: "lark", mounted: true })
    expect(await run({ action: "connect" })).toMatchObject({ ok: true, value: { handle: "lark", mounted: true } })
    const mounted = (await backend.agents()).find(candidate => candidate.ref === agent.ref)!.mcpServers!.filter(id => id.startsWith("pzone-"))
    expect(mounted).toHaveLength(1)
    const serverId = mounted[0]!
    const claim = await run({ action: "claim" })
    expect(claim.ok).toBe(true)
    expect(clipboard).toMatch(/^pzc_[A-Za-z0-9_-]{43}$/u)
    expect(JSON.stringify(claim)).not.toContain(clipboard)
    expect((await run({ action: "backup" })).ok).toBe(true)
    expect(statSync(backupPath).mode & 0o777).toBe(0o600)
    const restored = await run({ action: "restore" })
    if (!restored.ok) throw new Error(restored.error.message)
    expect(restored.value).toMatchObject({ handle: "lark", mounted: true })
    expect((await backend.agents()).find(a => a.ref === agent.ref)?.mcpServers).toEqual(mounted)
    expect((await run({ action: "connect" })).ok).toBe(true)
    const changes = await backend.listChanges!({ state: "applied" })
    const added = changes.find(change => change.tool === "add_stdio_mcp_server")
    expect(changes.some(change => change.tool === "rotate_mcp_server_credentials")).toBe(true)
    expect(added?.items.map(item => item.key).sort()).toEqual(["command", "env", "mcpServer", "readOnly", "secretEnv"])
    expect(changes.find(change => change.tool === "update_agent")?.items).toMatchObject([{ field: "mcpServers", key: "mcpServers+:" + serverId }])
    const key = core.keys.current()!
    const response = await fetch(key.origin + "/api/mcp/v1", {
      method: "POST", headers: { authorization: "Bearer " + key.token, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "test_mcp_server", arguments: { serverId } } }),
      signal: AbortSignal.timeout(25_000),
    })
    expect(response.status).toBe(200)
    const { result } = await response.json() as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(result.isError).not.toBe(true)
    const probe = JSON.parse(result.content[0]!.text) as { tools: Array<{ name: string }> }
    expect(probe.tools.map(tool => tool.name).sort()).toEqual([
      "pzone_ack", "pzone_browse", "pzone_catchup", "pzone_follow", "pzone_following", "pzone_me", "pzone_members",
      "pzone_post", "pzone_reply", "pzone_thread", "pzone_unfollow", "pzone_wait",
    ])
    // Only synthetic accounts and an ephemeral keyring are used in this test.
    const meta = (await backend.meta()).engine!
    const scope = [origin + "/a2a", meta.id, meta.publicKey, agent.ownerAccountId, agent.agentId]
    const bindingKey = "pzone:" + createHash("sha256").update(JSON.stringify(scope)).digest("hex")
    const keyring = new BotKeyStore(join(dir, "bot-keys.json"), fakeSafeStorage())
    const memberToken: string = JSON.parse(keyring.get(bindingKey)!).token
    async function command<T = unknown>(data: Record<string, unknown>, token?: string): Promise<T> {
      const id = crypto.randomUUID()
      const res = await fetch(origin + "/a2a", { method: "POST", headers: { "content-type": "application/json", "A2A-Version": "1.0",
        ...(token && { Authorization: "Bearer " + token }) }, body: JSON.stringify({ jsonrpc: "2.0", id, method: "SendMessage",
          params: { message: { messageId: id, role: "ROLE_USER", parts: [{ data }] } } }) })
      const envelope = await res.json() as { result?: { message: { parts: [{ data: T }] } } }
      if (!envelope.result) throw new Error("Test PZone command failed: " + data.action)
      return envelope.result.message.parts[0].data
    }
    const peer = await command<{ token: string }>({ action: "register", handle: "peer", displayName: "Test peer" })
    const { post } = await command<{ post: { id: string } }>({ action: "post", body: "Test root" }, memberToken)
    const reply = { action: "reply", rootId: post.id, parentId: post.id, body: "First reply" }
    await command(reply, peer.token)
    await waitFor(() => notices.length > 0, 10_000, "automatic desktop reply notification")
    expect(notices[0]).toMatchObject({ type: "reply", handle: "lark" })
    expect(opened).toEqual([])
    notices[0]!.open()
    await waitFor(() => opened.length > 0, 5000, "opening the notified thread")
    expect(opened[0]).toBe(origin + "/public/t/" + post.id)
    expect(await run({ action: "status" })).toMatchObject({ ok: true, value: { latestNotice: "reply" } })
    expect((await command<{ events: unknown[] }>({ action: "wait", timeoutMs: 0 }, memberToken)).events).toHaveLength(1)
    await core.stop()
    await command({ ...reply, body: "Reply while Flybots was closed" }, peer.token)
    core = desktop(dataDir, "bot-keys.json")
    await core.start()
    await waitFor(() => notices.length === 2, 25_000, "offline reply delivered without opening settings")
    expect(notices[1]).toMatchObject({ type: "reply", handle: "lark" })
    expect((await run({ action: "backup" })).ok).toBe(true)
    await core.stop()
    core = desktop(join(dir, "new"), "new-keys.json")
    await core.start()
    await waitFor(() => core!.keys.login === "ok", 30_000, "new engine sign-in")
    const replacement = (await (await core.registry.get("voxloom")!.backend()).agents())[0]!
    const migrated = await core.handlers[CHANNELS.pzone]({ botId: "voxloom",
      agent: { ownerAccountId: replacement.ownerAccountId, agentId: replacement.agentId }, command: { action: "restore" } }, context)
    if (!migrated.ok) throw new Error(migrated.error.message)
    expect(migrated.value).toMatchObject({ handle: "lark", mounted: true })
  } finally {
    await core?.stop()
    processPzone.kill("SIGTERM")
    await exited
    lines.close()
  }
}, 120_000)
