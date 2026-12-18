import { describe, expect, test } from "bun:test"
import { AgentApiError, type AgentBackend } from "../vendor/voxloom-agent-client/src/index.ts"
import { BackendRegistry, LocalVoxloomBot, projectHostEnvironment } from "../src/main/backends.ts"
import { KeyHolder, type ExecFile } from "../src/main/voxloom-key.ts"
import type { SidecarManager } from "../src/main/sidecar.ts"
import { FakeBackend, FakeBot, logged } from "./fakes.ts"

const unauthorized = () => new AgentApiError("unauthorized", "bad key", 401)

describe("BackendRegistry.call", () => {
  test("unauthorized refreshes the credential once and retries", async () => {
    const backend = new FakeBackend()
    backend.failures.agents = [unauthorized()]
    const bot = new FakeBot("b", backend)
    const registry = new BackendRegistry([bot])
    expect(await registry.call("b", (b) => b.agents())).toEqual([])
    expect(bot.refreshes).toBe(1)
    expect(backend.calls.filter((c) => c === "agents")).toHaveLength(2)
  })

  test("a second unauthorized surfaces, after exactly one refresh", async () => {
    const backend = new FakeBackend()
    backend.failures.agents = [unauthorized(), unauthorized()]
    const bot = new FakeBot("b", backend)
    await expect(new BackendRegistry([bot]).call("b", (b) => b.agents())).rejects.toMatchObject({ code: "unauthorized" })
    expect(bot.refreshes).toBe(1)
    expect(backend.calls.filter((c) => c === "agents")).toHaveLength(2)
  })

  test("when the refresh yields nothing the original error surfaces without a retry", async () => {
    const backend = new FakeBackend()
    backend.failures.agents = [unauthorized()]
    const bot = new FakeBot("b", backend, false)
    await expect(new BackendRegistry([bot]).call("b", (b) => b.agents())).rejects.toMatchObject({ code: "unauthorized" })
    expect(backend.calls.filter((c) => c === "agents")).toHaveLength(1)
  })

  test("other errors are not retried; an unknown bot is not_found", async () => {
    const backend = new FakeBackend()
    backend.failures.agents = [new AgentApiError("conversation_busy", "busy", 409)]
    const bot = new FakeBot("b", backend)
    const registry = new BackendRegistry([bot])
    await expect(registry.call("b", (b) => b.agents())).rejects.toMatchObject({ code: "conversation_busy" })
    expect(bot.refreshes).toBe(0)
    await expect(registry.call("nope", (b) => b.agents())).rejects.toMatchObject({ code: "not_found" })
  })

  test("events: an unauthorized open refreshes once and reopens; events then flow", async () => {
    const backend = new FakeBackend()
    let opens = 0
    const original = backend.events.bind(backend)
    backend.events = (id, options) => { opens += 1; if (opens === 1) return { [Symbol.asyncIterator]() { return { next: () => Promise.reject(unauthorized()) } } } as never; return original(id, options) }
    const bot = new FakeBot("b", backend)
    const seen: number[] = []
    backend.feed.emit(logged(1, { kind: "status", code: "running" }))
    backend.feed.finish()
    for await (const event of new BackendRegistry([bot]).events("b", "run-1")) seen.push(event.readSeq)
    expect(seen).toEqual([1])
    expect(bot.refreshes).toBe(1)
  })

  test("events: mid-stream unauthorized refreshes once and resumes from after cursor without duplicating events", async () => {
    const backend = new FakeBackend()
    const afters: Array<number | undefined> = []
    let opens = 0
    backend.events = (_id, options) => {
      opens += 1
      afters.push(options?.after)
      if (opens === 1) {
        return (async function* () {
          yield logged(1, { kind: "status", code: "running" })
          yield logged(2, { kind: "body.delta", outputId: "o1", delta: "Hel" })
          throw unauthorized()
        })()
      }
      return (async function* () {
        yield logged(3, { kind: "body.commit", outputId: "o1", text: "Hello" })
        yield logged(4, { kind: "terminal", code: "completed" })
      })()
    }
    const bot = new FakeBot("b", backend)
    const seen: number[] = []
    for await (const event of new BackendRegistry([bot]).events("b", "run-1")) seen.push(event.readSeq)
    expect(seen).toEqual([1, 2, 3, 4])
    expect(afters).toEqual([undefined, 2])
    expect(bot.refreshes).toBe(1)
  })

  test("events: quiet SSE idle close while run is active seamlessly continues from after cursor", async () => {
    const backend = new FakeBackend()
    backend.run.status = "running"
    const afters: Array<number | undefined> = []
    let opens = 0
    backend.events = (_id, options) => {
      opens += 1
      afters.push(options?.after)
      if (opens === 1) {
        return (async function* () {
          yield logged(1, { kind: "status", code: "running" })
          throw new AgentApiError("unavailable", "The event stream was lost: the connection closed before the run finished", 0)
        })()
      }
      return (async function* () {
        backend.run.status = "completed"
        yield logged(2, { kind: "body.commit", outputId: "o1", text: "Done after long tool" })
        yield logged(3, { kind: "terminal", code: "completed" })
      })()
    }
    const bot = new FakeBot("b", backend)
    const seen: number[] = []
    for await (const event of new BackendRegistry([bot]).events("b", "run-1")) seen.push(event.readSeq)
    expect(seen).toEqual([1, 2, 3])
    expect(afters).toEqual([undefined, 1])
    expect(opens).toBe(2)
  })
})

describe("LocalVoxloomBot", () => {
  function setup(tokens: string[]) {
    let n = 0
    const exec: ExecFile = (_file, _args, _options, callback) => {
      const token = tokens[Math.min(n++, tokens.length - 1)]!
      callback(null, JSON.stringify({ origin: "http://127.0.0.1:4000", audience: "http://127.0.0.1:4000", account: { accountId: "a" }, token }), "")
      return undefined
    }
    const keys = new KeyHolder({ binary: () => "/bin/voxloom", execFile: exec })
    const sidecar = { origin: "http://127.0.0.1:4000", view: { state: "running" }, onChange: () => () => undefined } as unknown as SidecarManager
    const built: Array<{ origin: string; token: string }> = []
    const backends: FakeBackend[] = []
    const bot = new LocalVoxloomBot({ sidecar, keys, createClient: (options) => { built.push({ origin: options.origin, token: options.token! }); const b = new FakeBackend(); backends.push(b); return b as AgentBackend } })
    return { bot, built, backends }
  }

  test("builds the client once with the key, rebuilds it after a refresh", async () => {
    const { bot, built, backends } = setup(["t1", "t2"])
    const registry = new BackendRegistry([bot])
    await registry.call("voxloom", (b) => b.agents())
    await registry.call("voxloom", (b) => b.agents())
    expect(built).toEqual([{ origin: "http://127.0.0.1:4000", token: "t1" }])
    backends[0]!.failures.agents = [unauthorized()]
    await registry.call("voxloom", (b) => b.agents())
    expect(built.map((b) => b.token)).toEqual(["t1", "t2"])
  })

  test("no running server is an `unavailable` error in words; not logged in is `unauthorized`", async () => {
    const down = new LocalVoxloomBot({ sidecar: { origin: null, view: { state: "not_installed" }, onChange: () => () => undefined } as unknown as SidecarManager, keys: new KeyHolder({ binary: () => null }) })
    await expect(down.backend()).rejects.toMatchObject({ code: "unavailable", message: "VoxLoom is not installed." })
    const exec: ExecFile = (_f, _a, _o, callback) => { callback(Object.assign(new Error("x"), { code: 5 }), "", "Not logged in for x; run: voxloom login"); return undefined }
    const bot = new LocalVoxloomBot({ sidecar: { origin: "http://127.0.0.1:1", view: { state: "running" }, onChange: () => () => undefined } as unknown as SidecarManager, keys: new KeyHolder({ binary: () => "/bin/voxloom", execFile: exec }) })
    await expect(bot.backend()).rejects.toMatchObject({ code: "unauthorized" })
    expect((await bot.describe()).problem).toContain("voxloom login")
  })

  test("describe reports capabilities from meta()", async () => {
    const { bot } = setup(["t1"])
    expect(await bot.describe()).toMatchObject({ id: "voxloom", kind: "voxloom", capabilities: { conversations: true, approvals: true, streaming: true } })
  })

  test("describe projects meta.hostEnvironment and filters invalid/unfound tools", async () => {
    const { bot, backends } = setup(["t1"])
    await bot.backend()
    backends[0]!.metaValue = {
      ...backends[0]!.metaValue,
      hostEnvironment: {
        mode: "host",
        detectedTools: [
          { id: "dws", cli: "dws", binary: "/Users/alice/.local/bin/dws" },
          { id: "github", cli: "gh", binary: "/opt/homebrew/bin/gh" },
        ],
      },
    }
    expect(await bot.describe()).toMatchObject({
      id: "voxloom",
      hostEnvironment: {
        mode: "host",
        detectedTools: [
          { id: "dws", cli: "dws", binary: "/Users/alice/.local/bin/dws" },
          { id: "github", cli: "gh", binary: "/opt/homebrew/bin/gh" },
        ],
      },
    })
    expect(projectHostEnvironment({ mode: "bogus", detectedTools: [] })).toBeUndefined()
    expect(projectHostEnvironment({ mode: "isolated" })).toEqual({ mode: "isolated", detectedTools: [] })
    expect(projectHostEnvironment({
      mode: "host",
      detectedTools: [
        { id: "dws", cli: "dws", binary: "/Users/alice/.local/bin/dws", extra: "dropped" },
        { id: "a1", cli: "a1", binary: "", found: false },
        { id: "bad", cli: "", binary: "/bin/bad" },
      ],
    })).toEqual({
      mode: "host",
      detectedTools: [{ id: "dws", cli: "dws", binary: "/Users/alice/.local/bin/dws" }],
    })
  })
})
