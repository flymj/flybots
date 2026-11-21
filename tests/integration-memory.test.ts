// The bundled VoxLoom's Agent memory (the `agent_self` operations memory_search / memory_get / memory_note) reached through Flybots' OWN call chain.
// REAL: `createCore` (src/main/core.ts) with its sidecar manager starting a real `voxloom up` from the sibling checkout's WORKING TREE
// (opt-in, FLYBOTS_VOXLOOM_WORKING_TREE=1: the capability exists only in the sibling's current HEAD, never in the vendored commit), the app's main-process
// handlers (runs.start / runs.attach / runs.get, the same channels the renderer uses, on the `quick` and `main` surfaces), Add a model through
// the secure-input service, Agent creation, a sidecar restart on the same data directory, and VoxLoom's real executor + Runtime + personal memory store.
// NOT real: the model. A scripted OpenAI-compatible endpoint on 127.0.0.1 (defined below) recognises this test's sentences and calls the memory tools a
// competent model would; it says nothing about whether a real model chooses to. No key is real; every directory is a temp directory.
import { chmodSync, existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, describe, expect, test } from "bun:test"
import { createCore } from "../src/main/core.ts"
import type { RunSink } from "../src/main/runs.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { ModelAddOutcome, NewAgentOutcome, Result, SecureEndedView, SecureRequestView, SecureSubmitOutcome } from "../src/shared/model.ts"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { converse, filesContaining, OutputCapture, scrubSecret } from "./real-model-harness.ts"
import { extractVoxloomForTest, voxloomProblem, voxloomUnderTest } from "./voxloom-source.ts"

afterAll(cleanup)

const OPTIONS = { allowWorkingTree: true }
const KEY = "sk-fake-memory-key-3c1a9e7b52"
const FACT = "my release train leaves every Thursday"
const sibling = join(import.meta.dir, "..", "..", "voxloom")

const problem = process.env.FLYBOTS_VOXLOOM_WORKING_TREE !== "1" ? "needs FLYBOTS_VOXLOOM_WORKING_TREE=1 (agent memory exists only in the ../voxloom working tree / HEAD, not in the vendored commit)"
  : voxloomProblem(OPTIONS) ?? (existsSync(join(sibling, "src", "memory", "agent-memory.ts")) ? null : "../voxloom has no src/memory/agent-memory.ts (no agent memory operations)")
if (problem !== null) console.warn(`[integration-memory] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip

// ---------------------------------------------------------------- the scripted endpoint

interface Message { role: string; name?: string; content?: unknown; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> }
interface ChatRequest { model?: string; stream?: boolean; messages: Message[]; tools?: Array<{ function: { name: string } }> }
const text = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => (typeof part === "object" && part !== null && "text" in part ? String((part as { text: unknown }).text) : "")).join("") : "")

/** The three operations as the model sees them on the wire (the Runtime qualifies them; discovered, never hard-coded). */
const memoryTool = (request: ChatRequest, op: "memory_note" | "memory_search" | "memory_get"): string | undefined => request.tools?.map((t) => t.function.name).find((n) => new RegExp(`agent.?self.*${op.replace("_", ".?")}`, "iu").test(n))

interface Captured { body: string; request: ChatRequest }

function startScriptedModel(): { url: string; captured: Captured[]; stop(): void } {
  const captured: Captured[] = []
  const decide = (request: ChatRequest): { content: string } | { call: { name: string; args: unknown } } => {
    const lastUser = request.messages.map((m, i) => ({ m, i })).filter(({ m }) => m.role === "user").at(-1)
    const ask = text(lastUser?.m.content)
    const answered = request.messages.slice((lastUser?.i ?? 0) + 1).some((m) => m.role === "tool")
    if (answered) return { content: "Done." }
    if (/keep in mind for later/u.test(ask)) { const name = memoryTool(request, "memory_note"); if (name !== undefined) return { call: { name, args: { text: `The owner's release train leaves every Thursday.`, idempotency_key: "memory-it-note-1" } } } }
    if (/what do you remember about the release train/iu.test(ask)) { const name = memoryTool(request, "memory_search"); if (name !== undefined) return { call: { name, args: { query: "release train" } } } }
    return { content: "Understood." }
  }
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = await req.text()
      const request = JSON.parse(body) as ChatRequest
      captured.push({ body: `${req.headers.get("authorization") ?? ""}\n${body}`, request })
      const decision = request.tools === undefined || request.tools.length === 0 ? { content: "Understood." } : decide(request)
      const calls = "call" in decision ? [{ index: 0, id: `call_${captured.length}`, type: "function", function: { name: decision.call.name, arguments: JSON.stringify(decision.call.args) } }] : undefined
      const delta = calls === undefined ? { role: "assistant", content: (decision as { content: string }).content } : { role: "assistant", content: null, tool_calls: calls }
      const finish = calls === undefined ? "stop" : "tool_calls"
      if (request.stream === true) {
        const chunk = (d: unknown, f: string | null = null): string => `data: ${JSON.stringify({ id: "fake", object: "chat.completion.chunk", created: 1, model: request.model, choices: [{ index: 0, delta: d, finish_reason: f }] })}\n\n`
        return new Response(chunk(delta) + chunk({}, finish) + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
      }
      const { tool_calls, ...message } = delta as { tool_calls?: unknown; role: string; content: unknown }
      return Response.json({ id: "fake", object: "chat.completion", created: 1, model: request.model, choices: [{ index: 0, message: calls === undefined ? message : { ...message, tool_calls: (tool_calls as NonNullable<typeof calls>).map(({ index: _i, ...rest }) => rest) }, finish_reason: finish }] })
    },
  })
  return { url: `http://127.0.0.1:${server.port}/v1`, captured, stop: () => { void server.stop(true) } }
}

const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }
const toolNames = (request: ChatRequest): string[] => request.tools?.map((t) => t.function.name) ?? []
/** The requests of the run whose first user message is `ask` (matched on the last user message of each request). */
const requestsAsking = (captured: Captured[], ask: RegExp): Captured[] => captured.filter(({ request }) => ask.test(text(request.messages.filter((m) => m.role === "user").at(-1)?.content)))
/** What a tool returned to the model: the Runtime wraps the operation's result as `{status, output: {...}}`; this is `output`, for the tool named `name`. */
const outputOf = (captured: Captured[], name: string | undefined): Record<string, any> | undefined => {
  for (const { request } of [...captured].reverse()) {
    const message = request.messages.find((m) => m.role === "tool" && m.name === name)
    if (message !== undefined) return (JSON.parse(text(message.content)) as { output: Record<string, any> }).output
  }
  return undefined
}
const systemText = (request: ChatRequest): string => request.messages.filter((m) => m.role === "system" || m.role === "developer").map((m) => text(m.content)).join("\n")

suite(`Agent memory through the app's run path (${voxloomUnderTest(OPTIONS)})`, () => {
  test("a note made on the quick-ask surface is found by a later run of the same Agent after a VoxLoom restart, and not by another Agent", async () => {
    const model = startScriptedModel()
    const capture = new OutputCapture()
    capture.install()
    const logged: string[] = []
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${extractVoxloomForTest(OPTIONS)} "$@"\n`)
    chmodSync(bin, 0o755)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const ended: SecureEndedView[] = []
    const desktop: DesktopHooks = { ...noDesktop, secureEnded: (view) => { ended.push(view) } }
    const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop, log: (message, error) => { logged.push(`${message} ${String(error)}`) } })
    const on = (surface: "main" | "quick" | "secure") => (channel: keyof typeof core.handlers, payload?: unknown, sink?: RunSink) => core.handlers[channel](payload, { sink: sink ?? { send: () => true }, surface })
    const main = on("main")
    const quick = on("quick")
    const secure = on("secure")
    const scrub = (t: string): string => scrubSecret(t, KEY)
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 60_000, `login (sidecar ${JSON.stringify(core.sidecar.view)})`)

      // ---- 1. Add the fake model (key only through the secure-input path) and create two Agents.
      const added = ok<ModelAddOutcome>(await main(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: "fake-memory", label: "Fake (memory test)", baseUrl: model.url, models: ["fake-1"] } }))
      expect(added.status).toBe("awaiting_key")
      const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
      expect(await ok<SecureSubmitOutcome>(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { apiKey: KEY } }))).toEqual({ status: "done" })
      await core.secure.whenIdle()
      await waitFor(() => core.sidecar.view.ready?.model === "ready", 60_000, `the model ready (${JSON.stringify(core.sidecar.view.ready)})`)
      const create = async (n: number, name: string) => {
        const created = ok<NewAgentOutcome>(await main(CHANNELS.agentsCreate, { botId: "voxloom", submission: `7e57c0de-0000-4000-8000-00000000010${n}`, name, purpose: "Help me", skills: [] }))
        if (created.status !== "done") throw new Error(`creating ${name} ended as ${created.status}`)
        return { ownerAccountId: created.agent.ownerAccountId, agentId: created.agent.agentId }
      }
      const pilot = await create(1, "Pilot")
      const other = await create(2, "Orbit")

      const talk = (call: ReturnType<typeof on>, agent: typeof pilot, conversation: string, management: boolean) => converse(call, { botId: "voxloom", agent, conversation, management, turnMs: 90_000, scrub })

      // ---- 2. Run A: the quick-ask surface. The page asks for management; the main process refuses it for this surface (management.ts: quick_ask).
      const a = await talk(quick, pilot, "memory-a", true).say("Please keep in mind for later: my release train leaves every Thursday.")
      expect(a.run.status).toBe("completed")
      const aRequests = requestsAsking(model.captured, /keep in mind for later/u)
      expect(aRequests.length).toBeGreaterThanOrEqual(2)
      const aTools = toolNames(aRequests[0]!.request)
      expect(aTools.some((n) => /voxloom_admin/iu.test(n))).toBe(false) // no management on the quick-ask surface
      const wire = { note: memoryTool(aRequests[0]!.request, "memory_note"), search: memoryTool(aRequests[0]!.request, "memory_search"), get: memoryTool(aRequests[0]!.request, "memory_get") }
      expect(wire.note).toBeDefined()
      expect(wire.search).toBeDefined()
      expect(wire.get).toBeDefined()
      console.log(`[integration-memory] wire names: ${JSON.stringify(wire)}`)
      expect(outputOf(aRequests, wire.note)).toMatchObject({ status: "noted" })

      // ---- 3. The VoxLoom restarts on the same data directory; run B is a LATER run of the same Agent in a DIFFERENT conversation, on the main surface (management switch off).
      await core.sidecar.restart()
      await waitFor(() => core.keys.login === "ok" && core.sidecar.view.ready?.model === "ready", 60_000, `login and model ready after the restart (${JSON.stringify(core.sidecar.view)})`)
      const bStart = model.captured.length
      const b = await talk(main, pilot, "memory-b", false).say("What do you remember about the release train?")
      expect(b.run.status).toBe("completed")
      const bRequests = requestsAsking(model.captured.slice(bStart), /what do you remember about the release train/iu)
      expect(bRequests.length).toBeGreaterThanOrEqual(2)
      expect(toolNames(bRequests[0]!.request).some((n) => /voxloom_admin/iu.test(n))).toBe(false)
      expect(memoryTool(bRequests[0]!.request, "memory_search")).toBeDefined()
      const bOut = outputOf(bRequests, wire.search)
      expect(JSON.stringify(bOut)).toContain("Thursday") // found THROUGH THE TOOL, after a restart and in another conversation
      // Harness-side injection: whether the fact was already in run B's first request (system text or the user turn) BEFORE any tool call.
      const injected = [systemText(bRequests[0]!.request), ...bRequests[0]!.request.messages.filter((m) => m.role === "user").map((m) => text(m.content))].some((t) => t.includes("Thursday"))
      console.log(`[integration-memory] run B saw the fact via injection before any tool call: ${injected}; via memory_search: true`)
      // BOTH happen (observed): VoxLoom's own retrieval puts the fact in run B's system prompt (a MEMORY_RETRIEVAL block, marked as an unconfirmed
      // observation) because the question matches it, and the model can also fetch it with memory_search. Either path alone would show the memory is live.
      expect(injected).toBe(true)
      expect(systemText(bRequests[0]!.request)).toContain("MEMORY_RETRIEVAL")

      // ---- 4. Isolation: another Agent of the same owner searches the same words and gets nothing.
      const cStart = model.captured.length
      const c = await talk(quick, other, "memory-c", false).say("What do you remember about the release train?")
      expect(c.run.status).toBe("completed")
      const cRequests = requestsAsking(model.captured.slice(cStart), /what do you remember about the release train/iu)
      expect(cRequests.length).toBeGreaterThanOrEqual(2)
      const cOut = outputOf(cRequests, wire.search)
      expect(cOut).toBeDefined()
      expect(JSON.stringify(cOut)).not.toContain("Thursday")
      console.log(`[integration-memory] other Agent's search result: ${JSON.stringify(cOut)}`)
      expect(cRequests.some((r) => r.body.includes("Thursday"))).toBe(false) // nor was it injected into the other Agent's prompt
    } finally {
      await core.stop()
      capture.uninstall()
      model.stop()
    }

    // ---- 5. The key reached the endpoint only as the Authorization header, and nowhere else.
    for (const { body } of model.captured) {
      const [header, ...rest] = body.split("\n")
      expect(header!.includes(KEY) || header === "").toBe(true)
      expect(rest.join("\n").includes(KEY)).toBe(false)
    }
    expect(capture.text.includes(KEY)).toBe(false)
    expect(logged.some((line) => line.includes(KEY))).toBe(false)
    expect(filesContaining(dir, KEY, (rel) => rel === "d/provisions.json")).toEqual([])
  }, 240_000)
})

