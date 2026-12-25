import { afterAll, describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { join } from "node:path"
import { readFileSync } from "node:fs"
import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { createAcpConnection, connectAcpBackend, testAcpAgent, AcpBot, ACP_HOST_NOTE, ACP_PRESETS, type AcpSpawn } from "../src/main/acp.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { fileSettingsIo, SettingsStore } from "../src/main/settings.ts"
import { Runs } from "../src/main/runs.ts"
import { parsers, CHANNELS } from "../src/shared/ipc.ts"
import { checkAcpCommand, isAcpPresetId } from "../src/shared/acp.ts"
import { fakeSafeStorage } from "./fakes.ts"
import { cleanup, tempDir } from "./helpers.ts"

afterAll(cleanup)

class FakeCli extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  received: Record<string, unknown>[] = []
  killed = false
  #buffer = ""
  handler: (message: Record<string, unknown>, cli: FakeCli) => void

  constructor(handler: (message: Record<string, unknown>, cli: FakeCli) => void) {
    super()
    this.handler = handler
    this.stdin.on("data", (chunk: Buffer) => {
      this.#buffer += chunk.toString("utf8")
      let end = this.#buffer.indexOf("\n")
      while (end !== -1) {
        const line = this.#buffer.slice(0, end)
        this.#buffer = this.#buffer.slice(end + 1)
        end = this.#buffer.indexOf("\n")
        if (line.trim() === "") continue
        const message = JSON.parse(line) as Record<string, unknown>
        this.received.push(message)
        this.handler(message, this)
      }
    })
  }

  send(message: Record<string, unknown>): void { this.stdout.write(`${JSON.stringify(message)}\n`) }
  reply(id: unknown, result: Record<string, unknown>): void { this.send({ jsonrpc: "2.0", id, result }) }
  notify(method: string, params: Record<string, unknown>): void { this.send({ jsonrpc: "2.0", method, params }) }
  kill(): boolean { this.killed = true; this.emit("exit", 0); return true }
}

function defaultHandler(message: Record<string, unknown>, cli: FakeCli): void {
  const method = message.method
  if (method === "initialize") cli.reply(message.id, { protocolVersion: 1, agentCapabilities: { promptCapabilities: {} }, agentInfo: { name: "fake-cli", version: "9.9" } })
  else if (method === "session/new") cli.reply(message.id, { sessionId: "sess-1" })
  else if (method === "session/prompt") {
    cli.notify("session/update", { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello " } } })
    cli.notify("session/update", { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "world" } } })
    cli.reply(message.id, { stopReason: "end_turn" })
  }
}

const spawnFake = (handler: (message: Record<string, unknown>, cli: FakeCli) => void = defaultHandler): { spawn: AcpSpawn; clis: FakeCli[] } => {
  const clis: FakeCli[] = []
  const spawn = ((_command: string, _args: readonly string[], _cwd: string) => {
    const cli = new FakeCli(handler)
    clis.push(cli)
    return cli as unknown as ChildProcessWithoutNullStreams
  }) as AcpSpawn
  return { spawn, clis }
}

async function until(predicate: () => boolean | Promise<boolean>, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error("condition not met in time")
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function collect(backend: Awaited<ReturnType<typeof connectAcpBackend>>["backend"], runId: string): Promise<string[]> {
  const kinds: string[] = []
  for await (const logged of backend.events(runId)) kinds.push(logged.event.kind)
  return kinds
}

describe("ACP connection", () => {
  test("initialize handshake announces no fs or terminal capabilities and the preset args are fixed", async () => {
    const { spawn, clis } = spawnFake()
    const { backend } = await connectAcpBackend({ preset: "qodercli", spawn })
    const init = clis[0]!.received.find(message => message.method === "initialize")!
    expect(init.params).toMatchObject({ protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
    const meta = await backend.meta()
    expect(meta.product).toBe("fake-cli")
    expect(meta.capabilities).toMatchObject({ transport: "acp", tokenStreaming: true, files: false, approvals: true })
    expect(ACP_PRESETS.find(preset => preset.id === "qodercli")!.args).toEqual(["--acp"])
    expect(ACP_PRESETS.find(preset => preset.id === "aerie")!.args).toEqual(["acp"])
  })

  test("a prompt streams deltas and completes with the joined text", async () => {
    const { spawn, clis } = spawnFake()
    const { backend } = await connectAcpBackend({ preset: "qodercli", spawn })
    const agents = await backend.agents()
    const run = await backend.startRun({ agent: { ownerAccountId: agents[0]!.ownerAccountId, agentId: agents[0]!.agentId }, input: "hi" })
    const kinds = await collect(backend, run.taskId)
    expect(kinds).toContain("body.start")
    expect(kinds.filter(kind => kind === "body.delta")).toHaveLength(2)
    expect(kinds.at(-1)).toBe("terminal")
    const done = await backend.getRun(run.taskId)
    expect(done.status).toBe("completed")
    expect(done.result?.text).toBe("Hello world")
    const prompt = clis[0]!.received.find(message => message.method === "session/prompt")!
    expect(prompt.params).toMatchObject({ sessionId: "sess-1", prompt: [{ type: "text", text: "hi" }, { type: "text", text: ACP_HOST_NOTE }] })
    expect(done.input).toBe("hi")
  })

  test("the host note is sent once per session, after the person's words, and never with a slash command", async () => {
    const { spawn, clis } = spawnFake()
    const { backend } = await connectAcpBackend({ preset: "codex", spawn })
    const agents = await backend.agents()
    const agent = { ownerAccountId: agents[0]!.ownerAccountId, agentId: agents[0]!.agentId }
    let conversation: string | undefined
    for (const input of ["/status", "hi", "again"]) {
      const run = await backend.startRun({ agent, input, ...(conversation === undefined ? {} : { conversation }) })
      conversation = run.conversation ?? undefined
      await collect(backend, run.taskId)
    }
    const prompts = clis[0]!.received.filter(message => message.method === "session/prompt").map(message => (message.params as { prompt: { text: string }[] }).prompt.map(block => block.text))
    expect(prompts).toEqual([["/status"], ["hi", ACP_HOST_NOTE], ["again"]])
  })

  test("a permission request waits for the owner and approve picks the agent's allow option", async () => {
    let promptId: unknown = null
    const { spawn, clis } = spawnFake((message, cli) => {
      if (message.method === "session/prompt") {
        promptId = message.id
        cli.send({ jsonrpc: "2.0", id: "agent-req-1", method: "session/request_permission", params: { sessionId: "sess-1", toolCall: { title: "Run rm -rf build" }, options: [{ optionId: "yes", kind: "allow_once", name: "Allow" }, { optionId: "no", kind: "reject_once", name: "Reject" }] } })
        return
      }
      if (message.id === "agent-req-1" && message.result !== undefined) {
        cli.notify("session/update", { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } } })
        cli.reply(promptId, { stopReason: "end_turn" })
        return
      }
      defaultHandler(message, cli)
    })
    const { backend } = await connectAcpBackend({ preset: "codex", spawn })
    const agents = await backend.agents()
    const run = await backend.startRun({ agent: { ownerAccountId: agents[0]!.ownerAccountId, agentId: agents[0]!.agentId }, input: "clean" })
    await until(async () => (await backend.getRun(run.taskId)).status === "waiting_for_approval")
    const waiting = await backend.getRun(run.taskId)
    expect(waiting.approvals).toHaveLength(1)
    expect(waiting.approvals[0]!.targetSummary).toBe("Run rm -rf build")
    await backend.approve(run.taskId, waiting.approvals[0]!.approvalId, { expectedRevision: waiting.revision, decision: "approve" })
    const outcome = clis[0]!.received.find(message => message.id === "agent-req-1" && message.result !== undefined)!
    expect(outcome.result).toMatchObject({ outcome: { outcome: "selected", optionId: "yes" } })
    await collect(backend, run.taskId)
    expect((await backend.getRun(run.taskId)).status).toBe("completed")
  })

  test("fs and terminal requests from the agent are refused", async () => {
    const { spawn, clis } = spawnFake((message, cli) => {
      if (message.method === "session/prompt") {
        cli.send({ jsonrpc: "2.0", id: "fs-1", method: "fs/read_text_file", params: { path: "/etc/passwd" } })
        cli.send({ jsonrpc: "2.0", id: "term-1", method: "terminal/create", params: { command: "sh" } })
        setTimeout(() => cli.reply(message.id, { stopReason: "end_turn" }), 20)
        return
      }
      defaultHandler(message, cli)
    })
    const { backend } = await connectAcpBackend({ preset: "opencode", spawn })
    const agents = await backend.agents()
    const run = await backend.startRun({ agent: { ownerAccountId: agents[0]!.ownerAccountId, agentId: agents[0]!.agentId }, input: "read" })
    await collect(backend, run.taskId)
    const fsReply = clis[0]!.received.find(message => message.id === "fs-1")!
    const termReply = clis[0]!.received.find(message => message.id === "term-1")!
    expect(fsReply.error).toBeDefined()
    expect(termReply.error).toBeDefined()
  })

  test("cancel sends session/cancel and the run ends cancelled", async () => {
    const { spawn, clis } = spawnFake((message, cli) => {
      if (message.method === "session/prompt") return
      if (message.method === "session/cancel") { cli.reply((clis[0]!.received.find(m => m.method === "session/prompt")!).id, { stopReason: "cancelled" }); return }
      defaultHandler(message, cli)
    })
    const { backend } = await connectAcpBackend({ preset: "qoderclicn", spawn })
    const agents = await backend.agents()
    const run = await backend.startRun({ agent: { ownerAccountId: agents[0]!.ownerAccountId, agentId: agents[0]!.agentId }, input: "long task" })
    await backend.cancel(run.taskId)
    expect(clis[0]!.received.some(message => message.method === "session/cancel")).toBe(true)
    await collect(backend, run.taskId)
    expect((await backend.getRun(run.taskId)).status).toBe("cancelled")
  })

  test("a CLI that exits mid-run fails the run with connection_lost", async () => {
    const { spawn, clis } = spawnFake((message, cli) => {
      if (message.method === "session/prompt") { setTimeout(() => cli.emit("exit", 1), 10); return }
      defaultHandler(message, cli)
    })
    const { backend } = await connectAcpBackend({ preset: "qodercli", spawn })
    const agents = await backend.agents()
    const run = await backend.startRun({ agent: { ownerAccountId: agents[0]!.ownerAccountId, agentId: agents[0]!.agentId }, input: "hi" })
    await collect(backend, run.taskId)
    const done = await backend.getRun(run.taskId)
    expect(done.status).toBe("failed")
    expect(clis[0]!.killed).toBe(false)
  })

  test("reply continues the same ACP session and files are refused", async () => {
    const { spawn, clis } = spawnFake()
    const { backend } = await connectAcpBackend({ preset: "aerie", spawn })
    const agents = await backend.agents()
    const agent = { ownerAccountId: agents[0]!.ownerAccountId, agentId: agents[0]!.agentId }
    const run = await backend.startRun({ agent, input: "first" })
    await collect(backend, run.taskId)
    const settled = await backend.getRun(run.taskId)
    const next = await backend.reply(run.taskId, { expectedRevision: settled.revision, message: "second" })
    expect(next.conversation).toBe(run.conversation)
    await collect(backend, next.taskId)
    expect(clis[0]!.received.filter(message => message.method === "session/new")).toHaveLength(1)
    await expect(backend.startRun({ agent, input: "x", files: [{ fileId: "f" }] } as never)).rejects.toThrow(/not supported over ACP/u)
  })
})

describe("ACP bot service", () => {
  function setup(initial?: Record<string, unknown>) {
    const dir = tempDir()
    const settingsFile = join(dir, "settings.json")
    const store = new SettingsStore(fileSettingsIo(settingsFile))
    if (initial !== undefined) store.update(raw => { Object.assign(raw, initial) })
    const keys = new BotKeyStore(join(dir, "bot-keys.json"), fakeSafeStorage(true))
    const registry = new BackendRegistry([])
    const { spawn, clis } = spawnFake()
    const service = new BotsService({ store, keys, registry, runs: new Runs(registry), bot: { keys }, acp: { spawn }, acpTest: { spawn } })
    return { store, registry, service, settingsFile, clis }
  }

  test("addAcp persists the record without any key, and the bot comes back after a reload", async () => {
    const s = setup()
    const view = s.service.addAcp({ name: "Qoder", preset: "qodercli" })
    expect(view).toMatchObject({ kind: "acp", name: "Qoder", removable: true, hasKey: false, host: "qodercli" })
    expect(JSON.parse(readFileSync(s.settingsFile, "utf8")).acpBots).toEqual([{ id: view.id, name: "Qoder", preset: "qodercli" }])
    expect(s.registry.get(view.id)?.kind).toBe("acp")
    expect(() => s.service.addAcp({ name: "Again", preset: "qodercli" })).toThrow(/already added/u)
    const reloaded = new BackendRegistry([])
    new BotsService({ store: s.store, keys: new BotKeyStore(join(tempDir(), "k.json"), fakeSafeStorage(true)), registry: reloaded, runs: new Runs(reloaded), bot: { keys: new BotKeyStore(join(tempDir(), "k2.json"), fakeSafeStorage(true)) } })
    expect(reloaded.get(view.id)?.kind).toBe("acp")
  })

  test("a custom command path is stored, used for the spawn, and remove closes the process", async () => {
    const s = setup()
    const view = s.service.addAcp({ name: "My Custom Qoder", preset: "qodercli", command: "/opt/bin/qodercli" })
    const described = await s.registry.get(view.id)!.describe()
    expect(described.capabilities).not.toBeNull()
    const agents = await (await s.registry.get(view.id)!.backend()).agents()
    expect(agents[0]?.name).toBe("My Custom Qoder")
    expect(s.clis).toHaveLength(1)
    s.service.remove(view.id)
    expect(s.clis[0]!.killed).toBe(true)
    expect(s.registry.has(view.id)).toBe(false)
    expect(s.store.read().acpBots).toHaveLength(0)
  })

  test("bots.test with an acp target reports the handshake and closes the probe process", async () => {
    const s = setup()
    const result = await s.service.test({ acp: { preset: "codex" } })
    expect(result).toMatchObject({ ok: true, name: "fake-cli", streaming: true, keyVerified: false })
    expect(s.clis[0]!.killed).toBe(true)
  })

  test("a doctored acpBots entry is dropped on read", () => {
    const s = setup({ acpBots: [
      { id: "acp-good-one-aaaaaaaaaaaa", name: "Good", preset: "aerie" },
      { id: "acp-bad-one-aaaaaaaaaaaaaa", name: "Bad", preset: "not-a-cli" },
      { id: "acp-bad-two-aaaaaaaaaaaaaa", name: "Bad", preset: "codex", command: "rm -rf /" },
    ] })
    expect(s.store.read().acpBots).toEqual([{ id: "acp-good-one-aaaaaaaaaaaa", name: "Good", preset: "aerie" }])
  })
})

describe("ACP payload validation", () => {
  test("bots.add accepts the acp shape and refuses unknown presets and shell commands", () => {
    const validate = parsers[CHANNELS.botsAdd]
    expect(validate({ name: "Q", acp: { preset: "qodercli" } })).toEqual({ name: "Q", acp: { preset: "qodercli" } })
    expect(validate({ name: "Q", acp: { preset: "codex", command: "/usr/local/bin/codex" } })).toEqual({ name: "Q", acp: { preset: "codex", command: "/usr/local/bin/codex" } })
    expect(() => validate({ name: "Q", acp: { preset: "evil" } })).toThrow()
    expect(() => validate({ name: "Q", acp: { preset: "codex", command: "sh -c evil" } })).toThrow()
    expect(() => validate({ name: "Q", acp: { preset: "codex", extra: 1 } })).toThrow()
    const test = parsers[CHANNELS.botsTest]
    expect(test({ acp: { preset: "aerie" } })).toEqual({ acp: { preset: "aerie" } })
  })

  test("checkAcpCommand refuses control characters, traversal and empty program paths", () => {
    expect(checkAcpCommand(undefined)).toEqual({ ok: true })
    expect(checkAcpCommand("/opt/bin/qodercli")).toEqual({ ok: true, value: "/opt/bin/qodercli" })
    expect(checkAcpCommand("qodercli").ok).toBe(true)
    expect(checkAcpCommand("a\nb").ok).toBe(false)
    expect(checkAcpCommand("/opt/../bin/x").ok).toBe(false)
    expect(checkAcpCommand("/opt/bin/").ok).toBe(false)
    expect(checkAcpCommand("$(evil)").ok).toBe(false)
    expect(isAcpPresetId("qodercli")).toBe(true)
    expect(isAcpPresetId("other")).toBe(false)
  })

  test("testAcpAgent times out cleanly against a silent command", async () => {
    const { spawn, clis } = spawnFake(() => undefined)
    const result = await testAcpAgent({ preset: "qodercli", spawn, timeoutMs: 60 })
    expect(result.ok).toBe(false)
    expect(clis[0]!.killed).toBe(true)
  })
})