// Runs the REAL `voxloom up` from the sibling checkout's source (through a tiny wrapper script standing in for the
// installed binary) on a throwaway data directory, and drives the app's own main-process modules against it: sidecar
// manager, key holder, backend registry, run streams and IPC handlers. No model is configured there, so the run must
// end with VoxLoom's `personal_model_unavailable` failure, surfaced as a clear state.
import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { readEndpoint } from "../vendor/voxloom-agent-client/src/node.ts"
import { createCore } from "../src/main/core.ts"
import type { RunSink } from "../src/main/runs.ts"
import { CHANNELS, runChannel } from "../src/shared/ipc.ts"
import type { AgentView, AppStatus, Result, RunStreamMessage, RunViewModel } from "../src/shared/model.ts"
import { chatReducer, emptyChat } from "../src/renderer/state/chat.ts"
import { describeFailure } from "../src/renderer/state/failure.ts"
import { alive, cleanup, script, tempDir, waitFor } from "./helpers.ts"

afterAll(cleanup)

const voxloomMain = join(import.meta.dir, "..", "..", "voxloom", "src", "main.ts")
const available = existsSync(voxloomMain) && existsSync(join(import.meta.dir, "..", "..", "voxloom", "node_modules"))
const suite = available ? describe : describe.skip

suite("against the real `voxloom up` (sibling checkout)", () => {
  test("start, attach, list Agents, run without a model, stop", async () => {
    const dir = tempDir()
    const dataDir = join(dir, "d")
    const bin = script(dir, "voxloom", `exec ${process.execPath} ${voxloomMain} "$@"`)
    // The transpile cache bun writes under HOME at exit would recreate the directory after cleanup.
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", PATH: process.env.PATH, VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const opened: string[] = []
    const core = createCore({ sidecar: { binSetting: bin, dataDir, env, readyTimeoutMs: 45_000 }, appVersion: "test", openExternal: (url) => { opened.push(url) } })
    const statuses: AppStatus[] = []
    core.onStatus((status) => statuses.push(status))
    const second = { current: null as ReturnType<typeof createCore> | null }
    try {
      // 1. Sidecar: spawned by us, ready with its own report.
      await core.start()
      expect(core.sidecar.view.state).toBe("running")
      expect(core.sidecar.view.ready).toMatchObject({ model: "missing", agent: "Assistant" })
      expect(core.sidecar.hasChild).toBe(true)
      const endpoint = readEndpoint({ dataDir })!
      expect(endpoint.origin).toBe(core.sidecar.origin!)

      // 2. Key holder: the login `voxloom up` made for its owner.
      await waitFor(() => core.keys.login === "ok", 15_000, "login state")
      expect(core.status().login).toBe("ok")
      expect(JSON.stringify(core.status())).not.toContain(core.keys.current()!.token)
      expect(statuses.length).toBeGreaterThan(0)

      // 3. Registry: the bot, its capabilities, the default Agent.
      const bots = await core.handlers[CHANNELS.botsList](undefined, { sink: { send: () => true }, surface: "main" as const }) as Result<unknown[]>
      expect(bots).toMatchObject({ ok: true, value: [{ id: "voxloom", capabilities: { conversations: true } }] })
      const agents = (await core.handlers[CHANNELS.agentsList]({ botId: "voxloom" }, { sink: { send: () => true }, surface: "main" as const })) as Result<AgentView[]>
      expect(agents.ok).toBe(true)
      const assistant = (agents as { value: AgentView[] }).value.find((agent) => agent.name === "Assistant")!
      expect(assistant).toBeDefined()
      expect(assistant.callable).toBe(true)

      // 4. A run: starts, streams, and ends with the model failure.
      const messages: RunStreamMessage[] = []
      const sink: RunSink = { send: (_channel, message) => { messages.push(message); return true } }
      const conversation = "fb-it-1"
      const started = (await core.handlers[CHANNELS.runsStart]({ botId: "voxloom", agent: { ownerAccountId: assistant.ownerAccountId, agentId: assistant.agentId }, input: "hello", conversation }, { sink, surface: "main" as const })) as Result<RunViewModel>
      expect(started.ok).toBe(true)
      const run = (started as { value: RunViewModel }).value
      await core.handlers[CHANNELS.runsAttach]({ botId: "voxloom", runId: run.runId }, { sink, surface: "main" as const })
      await waitFor(() => messages.some((message) => message.type === "end"), 40_000, "run end")
      let chat = chatReducer(chatReducer(emptyChat, { type: "sending", key: "k", input: "hello" }), { type: "started", key: "k", run })
      for (const message of messages) {
        if (message.type === "event") chat = chatReducer(chat, { type: "event", runId: run.runId, event: message.event })
        else chat = chatReducer(chat, { type: "end", runId: run.runId, run: message.run, error: message.error })
      }
      const turn = chat.turns[0]!
      expect(turn.status).toBe("failed")
      expect(turn.failure?.reasonCode).toBe("personal_model_unavailable")
      expect(describeFailure(turn.failure!, dataDir).title).toContain("no usable model")
      expect(runChannel(run.runId)).toBe(`flybots:run:${run.runId}`)

      // 5. The conversation is now listed and its history has the turn.
      const history = await core.handlers[CHANNELS.conversationsRuns]({ botId: "voxloom", conversationId: conversation }, { sink, surface: "main" as const }) as Result<Array<{ input: string }>>
      expect(history).toMatchObject({ ok: true, value: [{ input: "hello" }] })
      const conversations = await core.handlers[CHANNELS.conversationsList]({ botId: "voxloom" }, { sink, surface: "main" as const }) as Result<Array<{ id: string }>>
      expect((conversations as { value: Array<{ id: string }> }).value.map((item) => item.id)).toContain(conversation)

      // 6. A second app instance on the same data directory: the real `already_running` (exit 7) leads to attaching,
      //    and stopping it leaves the first one's VoxLoom alone.
      let first = true
      second.current = createCore({
        sidecar: { binSetting: bin, dataDir, env, attachPollMs: 500 },
        sidecarDeps: { readEndpoint: (options) => { if (first) { first = false; return null } return readEndpoint(options) } },
        appVersion: "test", openExternal: () => undefined,
      })
      await second.current.start()
      expect(second.current.sidecar.view.state).toBe("attached")
      expect(second.current.sidecar.hasChild).toBe(false)
      await second.current.stop()
      expect(alive(endpoint.pid)).toBe(true)
      expect(readEndpoint({ dataDir })?.pid).toBe(endpoint.pid)

      // 7. Stop: stdin closes, VoxLoom shuts down by itself and removes its endpoint file.
      await core.stop()
      expect(core.sidecar.view.state).toBe("stopped")
      await waitFor(() => !alive(endpoint.pid), 20_000, "voxloom exit")
      expect(readEndpoint({ dataDir })).toBeNull()
    } finally {
      await second.current?.stop()
      await core.stop()
    }
  }, 150_000)
})
