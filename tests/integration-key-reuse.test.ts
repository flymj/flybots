// One key for chat, pictures and voice, against a REAL `voxloom up` at the vendored commit: a chat provider is added with its key in the
// secure-input window, then pictures and a voice call use it without anybody typing or the app keeping it.
import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCore } from "../src/main/core.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { CHANNELS, EVENT_VOICE } from "../src/shared/ipc.ts"
import type { BotView, ImagegenProvidersListOutcome, ModelAddOutcome, Result, SecureRequestView } from "../src/shared/model.ts"
import type { VoiceEvent, VoiceSaveOutcome, VoiceStarted } from "../src/shared/voice.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { extractVoxloomForTest, voxloomProblem } from "./voxloom-source.ts"

afterAll(cleanup)
const options = { allowWorkingTree: true }
const problem = voxloomProblem(options)
if (problem !== null) console.warn(`[integration-key-reuse] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip
const KEY = "sk-fake-shared-key-0123456789"
const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }

suite("the key of a chat provider", () => {
  test("adds pictures without a key window and opens a voice call through the engine", async () => {
    const handshakes: string[] = []
    const provider = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(request, server) {
        handshakes.push(`${request.headers.get("authorization")} ${new URL(request.url).pathname}${new URL(request.url).search}`)
        return server.upgrade(request) ? undefined : new Response("no", { status: 404 })
      },
      websocket: {
        open(ws) { ws.send(JSON.stringify({ type: "session.created", session: {} })) },
        message(ws, raw) { if (JSON.parse(String(raw)).type === "session.update") ws.send(JSON.stringify({ type: "session.updated", session: {} })) },
      },
    })
    const dir = tempDir(), bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${extractVoxloomForTest(options)} "$@"\n`)
    chmodSync(bin, 0o755)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const connected: string[] = []
    const core = createCore({
      sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop: noDesktop,
      voice: {
        connect(url, headers, on) {
          connected.push(url + JSON.stringify(headers))
          const socket = new WebSocket(url, { headers } as unknown as string[])
          socket.onopen = () => on.open()
          socket.onmessage = ({ data }) => on.message(String(data))
          socket.onclose = ({ code, reason }) => on.closed(code, reason)
          return { send: (text) => socket.send(text), close: () => socket.close() }
        },
        status: async () => null, microphone: async () => true,
      },
    })
    const events: VoiceEvent[] = []
    const sink = { send: (channel: string, event: unknown) => { if (channel === EVENT_VOICE) events.push(event as VoiceEvent); return true } }
    const main = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: sink as never, surface: "main" })
    const secure = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: sink as never, surface: "secure" })
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 60_000, "login")
      expect(ok<BotView[]>(await main(CHANNELS.botsList))[0]!.capabilities).toMatchObject({ imagegen: true, providerKeyReuse: true })
      const baseUrl = `http://127.0.0.1:${provider.port}/v1`
      expect(ok<ModelAddOutcome>(await main(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: "gateway", label: "网关", baseUrl, models: ["m1"] } })).status).toBe("awaiting_key")
      const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
      ok(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { apiKey: KEY } }))
      await core.secure.whenIdle()

      const image = { botId: "voxloom", providerId: "gateway-image", label: "网关", adapter: "openai", baseUrl, models: ["gpt-image-1"], keyProviderId: "gateway", setDefault: true }
      expect(ok<ImagegenProvidersListOutcome>(await main(CHANNELS.imagegenUpdate, image))).toMatchObject({ status: "ok", defaultImagegen: { providerId: "gateway-image" }, providers: [{ apiKeyConfigured: true, keyProviderId: "gateway" }] })

      const voice = { protocol: "openai", label: "网关", url: "wss://ignored.example", models: ["gpt-realtime"], voice: "marin", from: { botId: "voxloom", providerId: "gateway" } }
      expect(ok<VoiceSaveOutcome>(await main(CHANNELS.voiceSave, voice)).status).toBe("saved")
      const call = ok<VoiceStarted>(await main(CHANNELS.voiceStart, { agentName: "小助手", recap: "" }))
      await waitFor(() => events.some((event) => event.type === "live"), 10_000, `a live call (${JSON.stringify(events)})`)
      ok(await main(CHANNELS.voiceStop, { callId: call.callId }))
      expect(handshakes).toContain(`Bearer ${KEY} /v1/realtime?model=gpt-realtime`)
      expect(connected).toHaveLength(1)
      expect(JSON.stringify([connected, events, core.store.read()])).not.toContain(KEY)
    } finally {
      await core.stop()
      await provider.stop(true)
    }
  }, 120_000)
})
