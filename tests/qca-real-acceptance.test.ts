// Task 6: the opt-in real QCA acceptance. Without a token the script must SKIP (never fake a pass).
// With a token it runs the real sequence; here we drive that SAME sequence against a captured,
// stateful Forward backend to prove the assertions are real and cover every required scenario:
// create/read-back, send/stream, history restart, idempotent retry, active-turn 409, cancel/reuse,
// allow/deny and SSE interruption + cursor recovery.
import { afterEach, expect, spyOn, test } from "bun:test"
import { QcaShellService } from "../src/main/qca-shell.ts"
import { memorySettingsIo } from "../src/main/settings.ts"
import { acceptanceConfig, runAcceptance, type AcceptanceCheck } from "../scripts/qca-real-acceptance.ts"

const PAT = "pat-acceptance-test"
const BASE = "/api/v1/forward"

// ---------------------------------------------------------------- gating

test("no token: acceptanceConfig returns null so the script skips", () => {
  expect(acceptanceConfig({})).toBeNull()
  expect(acceptanceConfig({ VOXLOOM_QCA_PAT: "   " })).toBeNull()
})

test("a token selects the region and the matching official endpoint", () => {
  expect(acceptanceConfig({ VOXLOOM_QCA_PAT: PAT })).toEqual({ pat: PAT, region: "global", endpoint: "https://api.qoder.com/api/v1/cloud" })
  expect(acceptanceConfig({ VOXLOOM_QCA_PAT: PAT, VOXLOOM_QCA_REGION: "cn" })).toEqual({ pat: PAT, region: "cn", endpoint: "https://api.qoder.com.cn/api/v1/cloud" })
})

// ---------------------------------------------------------------- a stateful Forward fake

interface Wire { id: string; type: string; session_id: string; processed_at: string; [key: string]: unknown }
interface SessionState { complete: Wire[]; status: string; active: boolean; controller: ReadableStreamDefaultController<Uint8Array> | null }

function fakeBackend(options: { confirmable?: boolean } = {}) {
  const confirmable = options.confirmable ?? true
  let seq = 0
  const nid = (p: string): string => `${p}_${++seq}`
  const now = (): string => new Date().toISOString()
  const templates: Array<Record<string, unknown>> = []
  const sessions = new Map<string, SessionState>()
  const sessionTemplate = new Map<string, string>()
  const idempotent = new Map<string, unknown>()
  const encoder = new TextEncoder()

  const ev = (sid: string, type: string, extra: Record<string, unknown> = {}): Wire => ({ id: nid("evt"), type, session_id: sid, processed_at: now(), ...extra })
  const text = (t: string) => [{ type: "text", text: t }]

  const emit = (sid: string, events: Wire[]): void => {
    const state = sessions.get(sid)!
    for (const event of events) {
      state.complete.push(event)
      const controller = state.controller
      if (controller !== null) {
        try { controller.enqueue(encoder.encode(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)) } catch { /* stream closed */ }
      }
    }
  }
  const idle = (sid: string, reason: string): Wire => ev(sid, "session.status_idle", { stop_reason: { type: reason } })

  const startTurn = (sid: string, userText: string): void => {
    const state = sessions.get(sid)!
    state.active = true; state.status = "running"
    emit(sid, [ev(sid, "user.message", { content: text(userText) }), ev(sid, "session.status_running")])
  }
  const finish = (sid: string, reply: string): void => {
    const state = sessions.get(sid)!
    state.active = false; state.status = "idle"
    emit(sid, [ev(sid, "agent.message", { content: text(reply) }), idle(sid, "end_turn")])
  }

  const page = (data: unknown[]) => ({ data, first_id: (data[0] as { id?: string })?.id ?? null, last_id: (data.at(-1) as { id?: string })?.id ?? null, has_more: false })

  const route = (method: string, url: URL, body: Record<string, unknown> | undefined, headers: Headers): Response => {
    const path = url.pathname
    if (method === "GET" && path === `${BASE}/templates`) return Response.json(page(templates))
    if (method === "GET" && path === `${BASE}/identities`) return Response.json(page([{ id: "idn_a", name: "Owner", enabled: true }]))
    if (method === "GET" && path === `${BASE}/environments`) return Response.json(page([{ id: "env_a", name: "Default" }]))
    if (method === "POST" && path === `${BASE}/templates`) {
      const id = nid("tmpl")
      const row = { type: "template", id, name: body?.name, model: "auto", environment_id: body?.environment_id, a2a: { enabled: true, description: (body?.a2a as { description?: string })?.description ?? "", skills: [] } }
      templates.push(row)
      return Response.json(row)
    }
    const templateRead = /^\/api\/v1\/forward\/templates\/(tmpl_\w+)$/u.exec(path)
    if (method === "GET" && templateRead) return Response.json(templates.find(t => t.id === templateRead[1]) ?? {})
    if (method === "GET" && path === `${BASE}/sessions`) {
      const tid = url.searchParams.get("template_id")
      const rows = [...sessions.keys()].filter(sid => sessionTemplate.get(sid) === tid).map(sid => sessionRow(sid))
      return Response.json(page(rows))
    }
    if (method === "POST" && path === `${BASE}/sessions`) {
      const sid = nid("sess")
      sessions.set(sid, { complete: [], status: "idle", active: false, controller: null })
      sessionTemplate.set(sid, String(body?.template_id))
      return Response.json(sessionRow(sid))
    }
    const streamMatch = /^\/api\/v1\/forward\/sessions\/(sess_\w+)\/events\/stream$/u.exec(path)
    if (method === "GET" && streamMatch) {
      const sid = streamMatch[1]!
      const state = sessions.get(sid)!
      const stream = new ReadableStream<Uint8Array>({ start(controller) { state.controller = controller } })
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
    }
    const eventsMatch = /^\/api\/v1\/forward\/sessions\/(sess_\w+)\/events$/u.exec(path)
    if (eventsMatch) {
      const sid = eventsMatch[1]!
      const state = sessions.get(sid)!
      if (method === "GET") {
        const after = url.searchParams.get("after_id")
        const index = after === null ? -1 : state.complete.findIndex(e => e.id === after)
        const rows = state.complete.slice(index + 1)
        return Response.json(page(rows))
      }
      // POST: send or confirm
      const key = headers.get("idempotency-key") ?? ""
      if (idempotent.has(key)) return Response.json(idempotent.get(key))
      const submitted = (body?.events as Array<Record<string, unknown>>)[0]!
      const receipt = { data: [{ ...submitted, id: nid("evt"), session_id: sid, processed_at: now() }] }
      idempotent.set(key, receipt)
      if (submitted.type === "user.tool_confirmation") {
        const toolUseId = String(submitted.tool_use_id)
        const allow = submitted.result === "allow"
        state.active = false; state.status = "idle"
        const frames = [ev(sid, "user.tool_confirmation", { tool_use_id: toolUseId, result: submitted.result })]
        if (allow) frames.push(ev(sid, "agent.tool_result", { tool_use_id: toolUseId, content: text("done") }), ev(sid, "agent.message", { content: text("Tool ran.") }))
        frames.push(idle(sid, "end_turn"))
        emit(sid, frames)
        return Response.json(receipt)
      }
      const userText = String((submitted.content as Array<{ text?: string }>)[0]?.text ?? "")
      if (state.active) return Response.json({ type: "error", error: { type: "conflict", message: "a turn is already running" } }, { status: 409 })
      if (userText === "Think for a little while before answering.") { startTurn(sid, userText); return Response.json(receipt) } // stays active
      if (userText === "A message whose stream we interrupt.") {
        startTurn(sid, userText)
        setTimeout(() => finish(sid, "Recovered reply."), 60)
        return Response.json(receipt)
      }
      if (userText.startsWith("Use a tool") || userText.startsWith("Use another")) {
        startTurn(sid, userText)
        state.active = false; state.status = "idle"
        if (confirmable) emit(sid, [ev(sid, "agent.tool_use", { name: "run_command", input: { command: "echo hi" } }), idle(sid, "requires_action")])
        else emit(sid, [ev(sid, "agent.message", { content: text("No tool needed.") }), idle(sid, "end_turn")])
        return Response.json(receipt)
      }
      startTurn(sid, userText)
      finish(sid, `Reply to: ${userText}`)
      return Response.json(receipt)
    }
    const cancelMatch = /^\/api\/v1\/forward\/sessions\/(sess_\w+)\/cancel$/u.exec(path)
    if (method === "POST" && cancelMatch) {
      const sid = cancelMatch[1]!
      const state = sessions.get(sid)!
      state.active = false; state.status = "idle"
      emit(sid, [ev(sid, "user.interrupt"), idle(sid, "cancelled")])
      return Response.json(sessionRow(sid))
    }
    const getMatch = /^\/api\/v1\/forward\/sessions\/(sess_\w+)$/u.exec(path)
    if (method === "GET" && getMatch) return Response.json(sessionRow(getMatch[1]!))
    throw new Error(`unexpected ${method} ${path}`)
  }

  const sessionRow = (sid: string) => ({
    id: sid, type: "session", identity_id: "idn_a",
    template: { id: sessionTemplate.get(sid) ?? "tmpl_a", type: "template", name: "Scratch", model: "auto", version: 1 },
    source_type: "api", status: sessions.get(sid)?.status ?? "idle", title: "Acceptance", metadata: {},
    outcome_evaluations: [], archived_at: null, created_at: now(), updated_at: now(),
  })

  return { route }
}

let restore: (() => void) | null = null
afterEach(() => { restore?.(); restore = null })

function wire(route: (method: string, url: URL, body: Record<string, unknown> | undefined, headers: Headers) => Response) {
  const spy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (...[input, init]: Parameters<typeof fetch>) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined
    return route(init?.method ?? "GET", new URL(String(input)), body, new Headers(init?.headers))
  }, { preconnect: () => undefined }))
  restore = () => spy.mockRestore()
}

test("the acceptance sequence passes every required scenario against a captured Forward backend", async () => {
  const backend = fakeBackend()
  wire(backend.route)
  const shell = new QcaShellService({ env: { VOXLOOM_QCA_PAT: PAT, VOXLOOM_QCA_ENDPOINT: "https://api.qoder.com/api/v1/cloud" }, io: memorySettingsIo(), sleep: async () => undefined })
  const checks: AcceptanceCheck[] = await runAcceptance({ shell, region: "global", waitMs: 3000, sleep: (ms) => new Promise(r => setTimeout(r, Math.min(ms, 10))) })
  shell.dispose()
  const byName = new Map(checks.map(c => [c.name, c]))
  const required = [
    "create/read-back: scratch bot is listed after creation",
    "send/stream: user echo, agent reply and end_turn arrive",
    "history restart: full history replays without duplicate ids",
    "idempotent retry: same body+key yields exactly one user message",
    "active-turn conflict: a second send is refused with turn_active",
    "cancel: the active turn ends cancelled",
    "reuse: the same session accepts a new turn after cancel",
    "allow: confirming allow completes the turn",
    "deny: confirming deny resolves the step as failed",
    "SSE interruption/cursor recovery: re-attach completes without duplicates",
  ]
  for (const name of required) {
    expect(byName.get(name), `missing check ${name}`).toBeDefined()
    expect(byName.get(name)!.ok, `${name}: ${byName.get(name)!.detail ?? ""}`).toBe(true)
  }
  expect(checks.every(c => c.ok)).toBe(true)
}, 20000)

test("a backend that never surfaces a tool confirmation reports allow/deny as not-exercised, never a fake pass", async () => {
  const backend = fakeBackend({ confirmable: false })
  wire(backend.route)
  const shell = new QcaShellService({ env: { VOXLOOM_QCA_PAT: PAT, VOXLOOM_QCA_ENDPOINT: "https://api.qoder.com/api/v1/cloud" }, io: memorySettingsIo(), sleep: async () => undefined })
  const checks = await runAcceptance({ shell, region: "global", waitMs: 300, sleep: (ms) => new Promise(r => setTimeout(r, Math.min(ms, 5))) })
  shell.dispose()
  const surfaced = checks.find(c => c.name === "allow/deny: a tool confirmation surfaced")
  expect(surfaced).toBeDefined()
  expect(surfaced!.ok).toBe(false)
  expect(surfaced!.detail ?? "").toContain("not exercised")
  // No allow/deny success is fabricated when no confirmation existed.
  expect(checks.some(c => c.name.startsWith("allow:") && c.ok)).toBe(false)
  expect(checks.some(c => c.name.startsWith("deny:") && c.ok)).toBe(false)
})