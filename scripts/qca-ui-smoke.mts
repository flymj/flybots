// UI plumbing smoke for the shared QCA workspace. Loads the REAL built page
// (dist/renderer/qca.html + qca.js + qca.css) in headless Chromium and injects a
// deterministic `window.flybots.qcaShell` fixture through addInitScript — the
// fixture exists only to drive the adapter/gateway plumbing without a network;
// the app itself never seeds data. Run with NODE (`bun run smoke:qca-ui`):
// erasable TypeScript only. Run `bun run build` first.
//
// Covered: bot selection + auto-open, search, per-session drafts, send while
// running (draft yes, send no), Cancel, Deny and Allow on a real tool approval,
// a blocked custom tool (named, no fake resolution), the account panel focus
// trap + a region-switch race, tablet inspector drawer, phone level-by-level
// navigation, Chinese typed with the built-in input method in the composer and in
// a dialog, a new conversation on a session-less bot, creating a bot end to
// end, the phone FIRST FRAME (never desktop), three-size resize, no console
// errors and no clipping.
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { chromium, type Page } from "playwright-core"

const root = resolve(import.meta.dirname, "..")
const shots = mkdtempSync(join(tmpdir(), "qca-ui-smoke-"))
console.log(`screenshots: ${shots}`)
const pagePath = join(root, "dist", "renderer", "qca.html")
for (const file of [pagePath, join(root, "dist", "renderer", "qca.js"), join(root, "dist", "renderer", "qca.css")]) {
  if (!existsSync(file)) { console.error(`missing ${file}: run \`bun run build\` first`); process.exit(2) }
}

// The deterministic gateway fixture, serialized into the page before any app
// script runs. Ids match the real IPC patterns; events are already-normalized
// frames exactly as the preload delivers them. No PAT, origin or URL anywhere.
function installFixture(): void {
  const w = window as unknown as Record<string, unknown>
  const ok = (value: unknown) => ({ ok: true, value })
  const now = Date.now()
  const bots = [
    { id: "qca-atlas", region: "global", templateId: "tpl_atlas", identityId: "idn_main", name: "Atlas", description: "Research companion for launch planning", accent: "#e8590c" },
    { id: "qca-nova", region: "global", templateId: "tpl_nova", identityId: "idn_main", name: "Nova", description: "Writes release notes from merged changes", accent: "#1971c2" },
    { id: "qca-orbit", region: "global", templateId: "tpl_orbit", identityId: "idn_main", name: "Orbit", description: "Renders charts from your weekly metrics", accent: "#e2a416" },
  ]
  const sessions: Record<string, Array<Record<string, unknown>>> = {
    "qca-atlas": [
      { id: "sess_atlas_one", botId: "qca-atlas", title: "Launch plan", status: "idle", updatedAt: now - 5 * 60000, preview: "The launch plan has three phases.", outcome: "complete" },
      { id: "sess_atlas_two", botId: "qca-atlas", title: "Earlier draft", status: "idle", updatedAt: now - 2 * 3600000, preview: "Draft outline ready.", outcome: "complete" },
    ],
    "qca-nova": [],
    "qca-orbit": [
      { id: "sess_orbit_one", botId: "qca-orbit", title: "Chart request", status: "idle", updatedAt: now - 3 * 3600000, preview: "Chart the weekly numbers", outcome: "waiting" },
    ],
    "qca-yuan": [],
  }
  const orbitTool = { id: "evt_o2", sessionId: "sess_orbit_one", type: "agent.custom_tool_use", at: now - 3 * 3600000 + 1000, tool: { toolUseId: "evt_o2", name: "render_chart", kind: "custom", input: { chart: "weekly-active-users", range: "7d" }, status: "blocked" } }
  const events: Record<string, Array<Record<string, unknown>>> = {
    sess_atlas_one: [
      { id: "evt_a1", sessionId: "sess_atlas_one", type: "user.message", at: now - 6 * 60000, text: "Summarize the launch plan" },
      { id: "evt_a2", sessionId: "sess_atlas_one", type: "agent.message", at: now - 5 * 60000, text: "The launch plan has three phases: private beta, public beta and general availability." },
      { id: "evt_a3", sessionId: "sess_atlas_one", type: "session.status_idle", at: now - 5 * 60000, stopReason: "end_turn" },
    ],
    sess_atlas_two: [
      { id: "evt_b1", sessionId: "sess_atlas_two", type: "user.message", at: now - 3 * 3600000, text: "Sketch an earlier draft" },
      { id: "evt_b2", sessionId: "sess_atlas_two", type: "agent.message", at: now - 2 * 3600000, text: "Draft outline ready." },
      { id: "evt_b3", sessionId: "sess_atlas_two", type: "session.status_idle", at: now - 2 * 3600000, stopReason: "end_turn" },
    ],
    sess_orbit_one: [
      { id: "evt_o1", sessionId: "sess_orbit_one", type: "user.message", at: now - 3 * 3600000, text: "Chart the weekly numbers" },
      orbitTool,
      { id: "evt_o3", sessionId: "sess_orbit_one", type: "session.status_idle", at: now - 3 * 3600000 + 2000, stopReason: "requires_action" },
    ],
  }
  const sinks = new Map<string, Set<(event: unknown) => void>>()
  const timers = new Map<string, Set<ReturnType<typeof setTimeout>>>()
  const log: string[] = []
  const environments = [{ id: "env_default", name: "Default" }]
  const create = {
    hold: false,
    settle: undefined as ((error?: string) => void) | undefined,
    submissions: [] as string[],
  }
  w.__qcaSmokeCreate = create
  let seq = 0
  const nid = (prefix: string): string => `${prefix}_smoke${++seq}`
  const emit = (sessionId: string, event: unknown): void => {
    const set = sinks.get(sessionId)
    if (set) for (const sink of [...set]) sink(event)
  }
  // Every delayed frame belongs to its session, so Cancel can stop the turn's
  // remaining frames instead of letting them land after the cancellation.
  const later = (sessionId: string, delay: number, fn: () => void): void => {
    let set = timers.get(sessionId)
    if (!set) { set = new Set(); timers.set(sessionId, set) }
    const handle = setTimeout(() => { set.delete(handle); fn() }, delay)
    set.add(handle)
  }
  const clearTurn = (sessionId: string): void => {
    const set = timers.get(sessionId)
    if (set) for (const handle of [...set]) clearTimeout(handle)
    set?.clear()
  }
  const schedule = (sessionId: string, frames: Array<[number, Record<string, unknown>]>): void => {
    for (const [delay, frame] of frames) later(sessionId, delay, () => emit(sessionId, frame))
  }
  const findSession = (sessionId: string): Record<string, unknown> | undefined => {
    for (const rows of Object.values(sessions)) {
      const found = rows.find(row => row.id === sessionId)
      if (found) return found
    }
    return undefined
  }
  const touch = (sessionId: string, patch: Record<string, unknown>): Record<string, unknown> => {
    const row = findSession(sessionId)!
    Object.assign(row, patch, { updatedAt: Date.now() })
    return { ...row }
  }
  const ev = (sessionId: string, type: string, extra: Record<string, unknown>): Record<string, unknown> =>
    ({ id: nid("evt"), sessionId, type, at: Date.now(), ...extra })

  const boundSkills = new Set<string>()
  const available = { available: true }
  const settingsSection = { state: "reported", items: [], action: available }

  // ---- A2A fixture (Task 4): one imported peer; runs stream on their own channels.
  const a2aBots: Array<Record<string, unknown>> = [
    { id: "a2a-peer", kind: "a2a", name: "Peer", host: "peer.example", agentUrl: "https://peer.example/a2a/agents/helper", description: "A remote helper over A2A", streaming: true, state: "ready" },
  ]
  const a2aRuns = new Map<string, { run: Record<string, unknown>; frames: Array<Record<string, unknown>>; timers: Set<ReturnType<typeof setTimeout>>; seq: number }>()
  const a2aSinks = new Map<string, Set<(frame: unknown) => void>>()
  const a2aEmit = (runId: string, frame: Record<string, unknown>): void => {
    a2aRuns.get(runId)?.frames.push(frame)
    const set = a2aSinks.get(runId)
    if (set) for (const sink of [...set]) sink(frame)
  }
  const a2aLater = (runId: string, delay: number, fn: () => void): void => {
    const state = a2aRuns.get(runId)
    if (!state) return
    const handle = setTimeout(() => { state.timers.delete(handle); fn() }, delay)
    state.timers.add(handle)
  }
  const a2aShell = {
    async bots() { log.push("a2aBots"); return ok(a2aBots.map(bot => ({ ...bot }))) },
    async paste() {
      log.push("a2aPaste")
      const bot = { id: "a2a-pasted", kind: "a2a", name: "Pasted", host: "paste.example", agentUrl: "https://paste.example/a2a/agents/pasted", description: "Imported from the clipboard", streaming: false, state: "ready" }
      if (!a2aBots.some(held => held.id === bot.id)) a2aBots.push(bot)
      return ok({ bot: { ...bot } })
    },
    async remove(botId: string) {
      log.push(`a2aRemove:${botId}`)
      const index = a2aBots.findIndex(bot => bot.id === botId)
      if (index >= 0) a2aBots.splice(index, 1)
      return ok(null)
    },
    async card(_botId: string) {
      return ok({
        meta: { backend: "a2a", product: "Peer", version: "1", api: { a2a: { protocolVersion: "1.0" } }, capabilities: {} },
        agents: [{ ref: "peer.example/helper", ownerAccountId: "peer.example", agentId: "helper", revision: 1, name: "Peer" }],
      })
    },
    async run(input: { op: string; botId: string; runId?: string; input?: string; conversation?: string }) {
      if (input.op === "start") {
        log.push(`a2aStart:${input.botId}`)
        const runId = nid("task")
        const text = String(input.input ?? "")
        const answer = `Peer answer to: ${text}`
        const run: Record<string, unknown> = { taskId: runId, status: "running", revision: 1, title: text.slice(0, 80), input: text, question: null, result: null, createdAt: Date.now(), conversation: input.conversation ?? null }
        const state = { run, frames: [] as Array<Record<string, unknown>>, timers: new Set<ReturnType<typeof setTimeout>>(), seq: 0 }
        a2aRuns.set(runId, state)
        const frame = (event: Record<string, unknown>): Record<string, unknown> => { state.seq += 1; return { type: "event", event: { readSeq: state.seq, at: Date.now(), event } } }
        const slow = text.startsWith("Slow")
        a2aLater(runId, 60, () => a2aEmit(runId, frame({ kind: "status", code: "running" })))
        a2aLater(runId, slow ? 60000 : 220, () => a2aEmit(runId, frame({ kind: "body.commit", outputId: "out1", text: answer })))
        a2aLater(runId, slow ? 60001 : 380, () => {
          run.status = "completed"; run.revision = 2; run.result = { text: answer, completedAt: Date.now() }
          a2aEmit(runId, frame({ kind: "terminal", code: "completed", resultOutputId: "out1" }))
          a2aEmit(runId, { type: "end", run: { ...run }, error: null })
        })
        return ok({ ...run })
      }
      if (input.op === "get") {
        log.push(`a2aGet:${input.runId}`)
        const state = a2aRuns.get(String(input.runId))
        return state ? ok({ ...state.run }) : { ok: false, error: { code: "not_found", message: "That task no longer exists on the peer." } }
      }
      return { ok: false, error: { code: "unsupported", message: "Unsupported run operation." } }
    },
    async events(input: { botId: string; runId: string; after?: number; detach?: boolean }) {
      if (input.detach === true) { log.push(`a2aDetach:${input.runId}`); return ok(null) }
      log.push(`a2aAttach:${input.runId}`)
      const state = a2aRuns.get(input.runId)
      if (state) {
        const after = input.after ?? 0
        for (const frame of state.frames) {
          const event = frame.event as { readSeq?: number } | undefined
          if (frame.type === "event" && (event?.readSeq ?? 0) <= after) continue
          const set = a2aSinks.get(input.runId)
          if (set) for (const sink of [...set]) sink(frame)
        }
      }
      return ok(null)
    },
    async cancel(_botId: string, runId: string) {
      log.push(`a2aCancel:${runId}`)
      const state = a2aRuns.get(runId)
      if (!state) return { ok: false, error: { code: "not_found", message: "That task no longer exists on the peer." } }
      for (const handle of [...state.timers]) clearTimeout(handle)
      state.timers.clear()
      state.run.status = "cancelled"; state.run.revision = Number(state.run.revision) + 1
      state.seq += 1
      a2aEmit(runId, { type: "event", event: { readSeq: state.seq, at: Date.now(), event: { kind: "terminal", code: "cancelled" } } })
      a2aEmit(runId, { type: "end", run: { ...state.run }, error: null })
      return ok({ ...state.run })
    },
  }
  const shell = {
    async agentSettings() {
      return ok({
        model: { source: "default", options: [], canSet: available, canInherit: available },
        skills: settingsSection, mcp: settingsSection, webFetch: settingsSection, connections: settingsSection,
      })
    },
    async catalog(input?: { region?: string }) {
      const region = input?.region ?? "global"
      log.push(`catalog:${region}`)
      if (region === "cn") {
        // Deliberately slow: a switch back to Global must outrun this read.
        await new Promise(resolve => setTimeout(resolve, 800))
        return ok({ region: "cn", bots: [{ id: "qca-yuan", region: "cn", templateId: "tpl_yuan", identityId: "idn_cn", name: "Yuan", description: "China-region assistant", accent: "#c2255c" }], identities: [{ id: "idn_cn", name: "Personal (CN)" }], environments: [{ id: "env_cn", name: "Default" }], fetchedAt: Date.now() })
      }
      return ok({ region: "global", bots: bots.map(bot => ({ ...bot })), identities: [{ id: "idn_main", name: "Personal" }], environments, fetchedAt: Date.now() })
    },
    async createEnvironment(input: { name: string; git: boolean; cursorOrigin: boolean }) {
      log.push(`createEnvironment:${input.name}:${input.git}:${input.cursorOrigin}`)
      const entry = { id: nid("env"), name: input.name }
      environments.push(entry)
      return ok(entry)
    },
    async botModels() {
      return ok([{ id: "ultimate", name: "Ultimate", efforts: [{ id: "high", name: "High" }] }])
    },
    async createBot(input: { name: string; description?: string; purpose: string; environmentId: string; startingModel?: { model: string; effort?: string } }) {
      log.push("createBot")
      if (input.startingModel) log.push("startingModel:" + input.startingModel.model + ":" + input.startingModel.effort)
      if (!environments.some(environment => environment.id === input.environmentId)) {
        return { ok: false, error: { code: "invalid_request", message: "Choose a listed environment." } }
      }
      await new Promise(resolve => setTimeout(resolve, 250))
      const bot = { id: nid("qca"), region: "global", templateId: nid("tpl"), identityId: "idn_main", name: input.name, description: input.purpose, accent: "#2f9e44" }
      log.push(`createdBot:${bot.name}:${bot.id}`)
      bots.push(bot)
      sessions[bot.id] = []
      return ok({ ...bot })
    },
    async openCollaboration(qcaBotId: string, phase: string) {
      log.push(`collaboration:${phase}:${qcaBotId}`)
      if (phase === "prepare" && qcaBotId === "qca-atlas") {
        await new Promise<void>(resolve => { w.__finishNavigation = resolve })
        delete w.__finishNavigation
      }
      if (qcaBotId === "qca-nova") return { ok: false, error: { code: "invalid_request", message: "Connect Nova under Local agents → Import Agent → Qoder Cloud Agent." } }
      return ok(null)
    },
    async sessions(qcaBotId: string) {
      log.push(`sessions:${qcaBotId}`)
      return ok((sessions[qcaBotId] ?? []).map(row => ({ ...row })))
    },
    async session(sessionId: string) {
      log.push(`session:${sessionId}`)
      const row = findSession(sessionId)
      return row ? ok({ ...row }) : { ok: false, error: { code: "not-found", message: "That conversation no longer exists." } }
    },
    async history(sessionId: string, after?: string) {
      log.push(`history:${sessionId}`)
      const all = events[sessionId] ?? []
      const index = after === undefined ? -1 : all.findIndex(event => event.id === after)
      const page = all.slice(index + 1)
      const last = page[page.length - 1]
      return ok({ sessionId, events: page.map(event => ({ ...event })), ...(last !== undefined ? { lastEventId: last.id } : {}), hasMore: false })
    },
    async sessionModels() {
      return ok([{ id: "ultimate", name: "Ultimate", efforts: [{ id: "high", name: "High" }] }])
    },
    async createSession(input: { qcaBotId: string; title?: string; submission: string; modelOverride?: { model: string; effort?: string } }) {
      if (input.modelOverride) log.push(`sessionModel:${input.qcaBotId}:${input.modelOverride.model}:${input.modelOverride.effort}`)
      log.push(`createSession:${input.qcaBotId}`)
      create.submissions.push(input.submission)
      if (create.hold) {
        create.hold = false
        const refusal = await new Promise<string | undefined>(resolve => { create.settle = resolve })
        create.settle = undefined
        if (refusal !== undefined) return { ok: false, error: { code: "offline", message: refusal } }
      }
      const row = { id: nid("sess"), botId: input.qcaBotId, title: input.title ?? "", status: "idle", updatedAt: Date.now(), preview: "", outcome: "unknown", modelOverride: input.modelOverride }
      sessions[input.qcaBotId] = [row, ...(sessions[input.qcaBotId] ?? [])]
      events[row.id] = []
      return ok({ ...row })
    },
    async send(input: { sessionId: string; text: string }) {
      log.push(`send:${input.sessionId}`)
      const row = findSession(input.sessionId)
      if (!row) return { ok: false, error: { code: "not-found", message: "That conversation no longer exists." } }
      const sessionId = input.sessionId
      const reply = ev(sessionId, "agent.message", { text: "Hi! I write release notes from merged changes. Tell me what shipped." })
      if (row.botId === "qca-nova") {
        // A plain completed turn: user message, running, streamed reply, end_turn.
        schedule(sessionId, [
          [80, ev(sessionId, "user.message", { text: input.text })],
          [200, ev(sessionId, "session.status_running", {})],
          [420, { id: nid("evt"), sessionId, type: "event_delta", at: Date.now(), delta: { eventId: reply.id, text: "Hi! I write release notes " } }],
          [560, { id: nid("evt"), sessionId, type: "event_delta", at: Date.now(), delta: { eventId: reply.id, text: "from merged changes. Tell me what shipped." } }],
          [760, reply],
          [900, ev(sessionId, "session.status_idle", { stopReason: "end_turn" })],
        ])
        later(sessionId, 950, () => { touch(sessionId, { status: "idle", outcome: "complete", preview: String(reply.text) }) })
        return ok(touch(sessionId, { status: "running", outcome: "running", preview: input.text }))
      }
      // A turn that stops on a real tool decision.
      const toolUse = ev(sessionId, "agent.tool_use", { tool: { toolUseId: "", name: "run_command", kind: "builtin", input: { command: "npm test" }, status: "waiting" } })
      ;(toolUse.tool as Record<string, unknown>).toolUseId = toolUse.id
      schedule(sessionId, [
        [80, ev(sessionId, "user.message", { text: input.text })],
        [200, ev(sessionId, "session.status_running", {})],
        [1000, toolUse],
        [1200, ev(sessionId, "session.status_idle", { stopReason: "requires_action" })],
      ])
      later(sessionId, 1250, () => { touch(sessionId, { status: "idle", outcome: "waiting" }) })
      return ok(touch(sessionId, { status: "running", outcome: "running", preview: input.text }))
    },
    async confirm(input: { sessionId: string; toolUseId: string; decision: "allow" | "deny" }) {
      log.push(`confirm:${input.decision}`)
      const sessionId = input.sessionId
      const allowed = input.decision === "allow"
      const finalText = allowed ? "All checks passed. The deployment is ready to proceed." : "Understood — I will not run that command."
      const reply = ev(sessionId, "agent.message", { text: finalText })
      const frames: Array<[number, Record<string, unknown>]> = [
        [80, ev(sessionId, "user.tool_confirmation", { tool: { toolUseId: input.toolUseId, name: "", kind: "builtin", input: {}, status: allowed ? "running" : "failed", ...(allowed ? {} : { result: "The user denied this tool call." }) } })],
        [200, ev(sessionId, "session.status_running", {})],
      ]
      if (allowed) {
        frames.push([420, ev(sessionId, "agent.tool_result", { tool: { toolUseId: input.toolUseId, name: "", kind: "builtin", input: {}, status: "done", result: "42 tests passed, 0 failed." } })])
        frames.push([600, { id: nid("evt"), sessionId, type: "event_delta", at: Date.now(), delta: { eventId: reply.id, text: "All checks passed. " } }])
        frames.push([740, { id: nid("evt"), sessionId, type: "event_delta", at: Date.now(), delta: { eventId: reply.id, text: "The deployment is ready to proceed." } }])
      }
      frames.push([900, reply])
      frames.push([1050, ev(sessionId, "session.status_idle", { stopReason: "end_turn" })])
      schedule(sessionId, frames)
      later(sessionId, 1100, () => { touch(sessionId, { status: "idle", outcome: "complete", preview: finalText }) })
      return ok(touch(sessionId, { status: "running", outcome: "running" }))
    },
    async cancel(sessionId: string) {
      log.push(`cancel:${sessionId}`)
      clearTurn(sessionId)
      schedule(sessionId, [
        [80, ev(sessionId, "user.interrupt", {})],
        [220, ev(sessionId, "session.status_idle", { stopReason: "cancelled" })],
      ])
      later(sessionId, 260, () => { touch(sessionId, { status: "idle", outcome: "cancelled" }) })
      return ok(touch(sessionId, { status: "canceling", outcome: "running" }))
    },
    async attach(sessionId: string) { log.push(`attach:${sessionId}`); return ok(null) },
    async detach(sessionId: string) { log.push(`detach:${sessionId}`); return ok(null) },
    async credentialState(region: string) {
      // China deliberately reports a transient storage failure: Connect must stay
      // actionable so the user can retry instead of facing a dead grey button.
      if (region === "cn") return ok({ region, state: "unavailable", detail: "Secure storage is unavailable on this device." })
      return ok({ region, state: "connected" })
    },
    async connect(region: string) { return ok({ region, state: "connected" }) },
    async disconnect(region: string) { return ok({ region, state: "missing" }) },
    async notificationState() { return ok({ state: "unavailable", detail: "Attention notifications are available in the mobile app." }) },
    async registerNotifications() { return ok({ state: "unavailable", detail: "Attention notifications are available in the mobile app." }) },
    async unregisterNotifications() { return ok({ state: "unavailable", detail: "Attention notifications are available in the mobile app." }) },
  }
  let fullscreen = true
  let fullscreenListener: ((value: boolean) => void) | undefined
  w.flybots = {
    // The real shipped bytes, read by installIme below; the page still checks their digest.
    async imeAsset(name: string) {
      const asset = await (w.__smokeImeAsset as (name: string) => Promise<{ base64: string; sha256: string }>)(name)
      return ok({ bytes: Uint8Array.from(atob(asset.base64), char => char.charCodeAt(0)), sha256: asset.sha256 })
    },
    qcaShell: shell,
    a2aShell,
    onA2aRun(runId: string, listener: (frame: unknown) => void) {
      let set = a2aSinks.get(runId)
      if (!set) { set = new Set(); a2aSinks.set(runId, set) }
      set.add(listener)
      return () => { set.delete(listener) }
    },
    async marketplaceSearch(input: { target: { qcaBotId: string }; query: string }) {
      const id = input.target.qcaBotId
      log.push(`marketplace:search:${id}:${input.query}`)
      if (input.query === "late") {
        await new Promise<void>(resolve => { w.__finishMarketplaceSearch = resolve })
        delete w.__finishMarketplaceSearch
      }
      const name = input.query === "late" ? "late-atlas-skill" : "ce-plan"
      return ok({
        revision: "a".repeat(40), entries: [{
          packageId: "compound-engineering", entryId: name, version: "1.0", description: "Plan the work",
          ...(id === "qca-atlas" ? {
            installed: true, installedVersion: "3", enabled: boundSkills.has(id),
            ...(!boundSkills.has(id) && { action: "Enable for this Agent" }),
          } : { reason: "This QCA instance does not provide this version." }),
        }],
      })
    },
    async marketplaceApply(input: { target: { qcaBotId: string }; entryId: string; enable: boolean }) {
      log.push(`marketplace:bind:${input.target.qcaBotId}:${input.entryId}:${input.enable}`)
      boundSkills.add(input.target.qcaBotId)
      return ok({ message: "Qoder confirmed the Skill binding for this Bot." })
    },
    async fullscreenStatus() { return ok(fullscreen) },
    onFullscreenChanged(listener: (value: boolean) => void) { fullscreenListener = listener; return () => { fullscreenListener = undefined } },
    async exitFullscreen() { fullscreen = false; fullscreenListener?.(false); return ok(undefined) },
    async appPage(page: string) { log.push(`appPage:${page}`); return ok({ page }) },
    onSecureEnded(listener: () => void) {
      const set = (w.__qcaSecureListeners ??= new Set<() => void>()) as Set<() => void>
      set.add(listener)
      return () => { set.delete(listener) }
    },
    onQcaSession(sessionId: string, listener: (event: unknown) => void) {
      let set = sinks.get(sessionId)
      if (!set) { set = new Set(); sinks.set(sessionId, set) }
      set.add(listener)
      return () => { set.delete(listener) }
    },
  }
  w.__qcaSmokeLog = log
}

// Records every data-layout value the workspace root ever carries, so the
// first-frame check can prove a phone never painted desktop even once.
function installLayoutRecorder(): void {
  const layouts: string[] = []
  const record = (): void => {
    const value = document.querySelector(".qca")?.getAttribute("data-layout")
    if (value && layouts[layouts.length - 1] !== value) layouts.push(value)
  }
  new MutationObserver(record).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-layout"] })
  ;(window as unknown as Record<string, unknown>).__qcaLayouts = layouts
}

const failures: string[] = []
function check(name: string, condition: boolean, detail?: string): void {
  if (condition) console.log(`  ok  ${name}`)
  else { failures.push(name); console.error(`FAIL  ${name}${detail ? `: ${detail}` : ""}`) }
}

/** Serves assets/ime to a page the way the main process does. */
async function installIme(page: Page): Promise<void> {
  const files: Record<string, string> = { "pinyin-dict": "pinyin.dict", "pinyin-index": "pinyin.index", "wubi86-index": "wubi86.index" }
  await page.exposeFunction("__smokeImeAsset", (name: string) => {
    const bytes = readFileSync(join(root, "assets", "ime", files[name]!))
    return { base64: bytes.toString("base64"), sha256: createHash("sha256").update(bytes).digest("hex") }
  })
}

async function noOverflow(page: Page, label: string): Promise<void> {
  const report = await page.evaluate(() => {
    const problems: string[] = []
    const doc = document.documentElement
    if (doc.scrollWidth > window.innerWidth + 1) problems.push(`page horizontal overflow ${doc.scrollWidth}>${window.innerWidth}`)
    if (doc.scrollHeight > window.innerHeight + 1) problems.push(`page vertical overflow ${doc.scrollHeight}>${window.innerHeight}`)
    for (const selector of [".botlist", ".bot-rows", ".workspace-home", ".chat", ".inspector", ".composer", ".timeline", ".chat-head", ".botlist-head", ".qdialog"]) {
      for (const element of Array.from(document.querySelectorAll(selector))) {
        if (element.scrollWidth > element.clientWidth + 1) problems.push(`${selector} clips horizontally (${element.scrollWidth}>${element.clientWidth})`)
        const box = element.getBoundingClientRect()
        if (box.width > 0 && (box.right > window.innerWidth + 1 || box.left < -1)) problems.push(`${selector} outside the viewport`)
      }
    }
    return problems
  })
  check(`${label}: no clipping or overflow`, report.length === 0, report.join("; "))
}

const focusInDialog = (page: Page): Promise<boolean> => page.evaluate(() => {
  const dialog = document.querySelector(".qdialog")
  return dialog !== null && dialog.contains(document.activeElement)
})

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const consoleErrors: string[] = []
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()) })
  page.on("pageerror", error => consoleErrors.push(String(error)))
  await installIme(page)
  await page.addInitScript(installFixture)
  await page.goto(pathToFileURL(pagePath).href)

  // ---- desktop: home, selection, search, drafts -----------------------------
  await page.getByRole("heading", { name: "Bots", exact: true }).waitFor()
  await page.locator(".bot-row").first().waitFor()
  check("desktop: four bot rows (QCA + A2A), recency order", await page.locator(".bot-row").count() === 4
    && (await page.locator(".bot-row .bot-name").first().textContent()) === "Atlas")
  await page.locator(".workspace-home .chat-link", { hasText: "Earlier draft" }).waitFor()
  check("desktop: home shows recent and waiting chats without an empty inspector",
    await page.locator('.qca[data-layout="desktop"] .botlist').isVisible()
    && await page.locator(".workspace-home .chat-link", { hasText: "Orbit" }).isVisible()
    && await page.locator(".inspector").count() === 0)
  check("desktop: home links to an imported peer without a chat", await page.locator(".peer-shortcuts button", { hasText: "Peer" }).isVisible())
  await noOverflow(page, "desktop home")
  await page.screenshot({ path: join(shots, "desktop-home.png") })

  const exit = page.locator(".botlist-head").getByRole("button", { name: "Exit full screen" })
  await exit.click()
  await exit.waitFor({ state: "detached" })

  // ---- desktop: the local-agents entry switches to the VoxLoom app -----------
  check("desktop: Local agents entry is visible", await page.getByLabel("Local agents", { exact: true }).isVisible())
  await page.getByLabel("Local agents", { exact: true }).click()
  check("desktop: Local agents entry asks for the local page", await page.evaluate(() => (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog.includes("appPage:local")))

  await page.locator(".bot-row", { hasText: "Atlas" }).click()
  await page.getByText("Summarize the launch plan").waitFor()
  await page.getByText("The launch plan has three phases", { exact: false }).first().waitFor()
  check("desktop: selection auto-opens latest conversation with history", await page.locator(".bubble-user").count() === 1)
  check("desktop: inspector lists both conversations", await page.locator(".session-row").count() === 2)
  check("desktop: completed turn reads Ready", (await page.locator(".chat-head-status").textContent())?.includes("Ready") === true)

  const detailsToggle = page.locator(".chat-head-actions").getByLabel("Bot details")
  await detailsToggle.click()
  check("desktop: expanding the chat hides the details panel", await page.locator(".inspector").count() === 0)
  await detailsToggle.click()
  await page.locator(".inspector").waitFor()
  await page.keyboard.press("Control+k")
  check("desktop: quick search receives focus", await page.getByLabel("Search bots").evaluate(element => document.activeElement === element))
  await page.getByLabel("Search bots").fill("atlas earlier")
  await page.locator(".bot-rows .chat-link", { hasText: "Earlier draft" }).click()
  await page.getByText("Sketch an earlier draft").waitFor()
  await page.getByLabel("Search bots").fill("")
  const tabs = page.locator(".directory-tabs")
  await tabs.getByRole("button", { name: /Waiting/ }).click()
  check("desktop: waiting includes just the pending request", await page.locator(".bot-rows .chat-link").count() === 1
    && await page.locator(".bot-rows .chat-link", { hasText: "Orbit" }).isVisible())
  await tabs.getByRole("button", { name: "Recent" }).click()
  await page.locator(".bot-rows .chat-link", { hasText: "Launch plan" }).click()
  await tabs.getByRole("button", { name: "Bots" }).click()
  await page.getByText("Summarize the launch plan").waitFor()

  // ---- marketplace: bind a mapped version and discard a previous Bot's result ----
  const agentSettings = page.getByRole("button", { name: "Agent settings", exact: true })
  const marketplaceQuery = page.getByLabel("Search marketplace skills")
  const marketplaceSearch = page.getByRole("button", { name: "Search", exact: true })
  await agentSettings.click()
  await marketplaceQuery.fill("ce-plan")
  await marketplaceSearch.click()
  await page.getByRole("button", { name: "Enable for this Agent", exact: true }).click()
  await page.getByText("Enabled for this Agent", { exact: true }).waitFor()
  check("marketplace: binding targets selected Bot", await page.evaluate(() =>
    (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog.includes("marketplace:bind:qca-atlas:ce-plan:true")))
  await marketplaceQuery.fill("late")
  await marketplaceSearch.click()
  await page.waitForFunction(() => Boolean((window as unknown as { __finishMarketplaceSearch?: () => void }).__finishMarketplaceSearch))
  await page.locator(".bot-row", { hasText: "Nova" }).click()
  if (!(await marketplaceQuery.isVisible())) await agentSettings.click()
  await marketplaceQuery.fill("ce-plan")
  await marketplaceSearch.click()
  await page.getByText("This QCA instance does not provide this version.").waitFor()
  await page.evaluate(() => (window as unknown as { __finishMarketplaceSearch: () => void }).__finishMarketplaceSearch())
  check("marketplace: late Atlas results do not replace Nova results", await page.getByText("late-atlas-skill").count() === 0
    && await page.getByRole("button", { name: "Enable for this Agent", exact: true }).count() === 0)
  await agentSettings.click()
  await page.locator(".bot-row", { hasText: "Atlas" }).click()
  await page.getByText("Summarize the launch plan").waitFor()

  await page.getByLabel("Search bots").fill("nov")
  check("desktop: search filters to Nova", await page.locator(".bot-row").count() === 1
    && (await page.locator(".bot-row .bot-name").textContent()) === "Nova")
  await page.getByLabel("Search bots").fill("")
  check("desktop: clearing search restores rows", await page.locator(".bot-row").count() === 4)

  const composer = page.getByLabel("Message", { exact: true })
  await composer.fill("Keep this draft")
  await page.locator(".session-row", { hasText: "Earlier draft" }).click()
  await page.getByText("Sketch an earlier draft").waitFor()
  check("desktop: switching sessions starts a fresh draft", await composer.inputValue() === "")
  await page.locator(".session-row", { hasText: "Launch plan" }).click()
  await page.getByText("Summarize the launch plan").waitFor()
  check("desktop: per-session draft is kept", await composer.inputValue() === "Keep this draft")
  await page.getByLabel("Back to home").click()
  const resume = page.locator(".workspace-home .chat-link", { hasText: "Launch plan" })
  await resume.locator(".draft-indicator").waitFor()
  await resume.click()
  await page.getByText("Summarize the launch plan").waitFor()
  check("desktop: resuming from home keeps the draft", await composer.inputValue() === "Keep this draft")

  // ---- desktop: send, running gate, Cancel ----------------------------------
  await composer.fill("Run the deployment check")
  await page.getByLabel("Send", { exact: true }).click()
  await page.locator(".bubble-user", { hasText: "Run the deployment check" }).waitFor()
  check("desktop: running turn offers Cancel", await page.getByRole("button", { name: "Cancel", exact: true }).isVisible())
  check("desktop: running turn blocks Send", await page.getByLabel("Send", { exact: true }).isDisabled())
  await composer.fill("A draft while it works")
  check("desktop: running turn still accepts a draft", await composer.inputValue() === "A draft while it works")
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await page.locator(".chat-head-status").filter({ hasText: "Cancelled" }).waitFor({ timeout: 5000 })
  check("desktop: Cancel ends the turn", (await page.locator(".chat-head-status").textContent())?.includes("Cancelled") === true)
  check("desktop: after Cancel the composer can send again", await page.getByLabel("Send", { exact: true }).isEnabled())
  await page.screenshot({ path: join(shots, "desktop-cancelled.png") })

  // ---- desktop: Deny on a real approval -------------------------------------
  await page.getByLabel("Send", { exact: true }).click()
  await page.getByText("Allow run_command to run?").waitFor({ timeout: 5000 })
  const approvalInput = await page.locator(".approval pre").textContent()
  check("desktop: waiting turn shows the real pending tool", approvalInput?.includes("npm test") === true)
  check("desktop: header reads Needs your decision", (await page.locator(".chat-head-status").textContent())?.includes("Needs your decision") === true)
  check("desktop: waiting turn blocks Send", await page.getByLabel("Send", { exact: true }).isDisabled())
  await page.getByRole("button", { name: "Deny", exact: true }).click()
  await page.locator(".bubble-agent", { hasText: "Understood — I will not run that command." }).waitFor({ timeout: 5000 })
  await page.locator(".chat-head-status").filter({ hasText: "Ready" }).waitFor({ timeout: 5000 })
  check("desktop: Deny resolves the step as failed", await page.locator(".step.state-failed").count() === 1)

  // ---- desktop: Allow completes the turn ------------------------------------
  await composer.fill("Run the final check")
  await page.getByLabel("Send", { exact: true }).click()
  await page.getByText("Allow run_command to run?").waitFor({ timeout: 5000 })
  await composer.fill("A draft while it works")
  await page.getByRole("button", { name: "Allow", exact: true }).click()
  await page.locator(".bubble-agent", { hasText: "All checks passed. The deployment is ready to proceed." }).waitFor({ timeout: 5000 })
  await page.locator(".chat-head-status").filter({ hasText: "Ready" }).waitFor({ timeout: 5000 })
  check("desktop: approval completes the turn", (await page.locator(".chat-head-status").textContent())?.includes("Ready") === true)
  check("desktop: step resolved to done", await page.locator(".step.state-done").count() === 1)
  check("desktop: draft survived the turn", await composer.inputValue() === "A draft while it works")
  await composer.fill("")
  await noOverflow(page, "desktop")
  await page.screenshot({ path: join(shots, "desktop.png") })

  // ---- desktop: a blocked custom tool is honest ------------------------------
  await page.locator(".bot-row", { hasText: "Orbit" }).click()
  await page.locator(".approval.blocked").waitFor({ timeout: 5000 })
  const blockedText = (await page.locator(".approval.blocked").textContent()) ?? ""
  check("blocked: card names the custom tool", blockedText.includes("render_chart"))
  check("blocked: card asks for a client that supports the tool", /client that supports/iu.test(blockedText))
  check("blocked: no Allow or Deny is offered", await page.locator(".approval.blocked button").count() === 0)
  check("blocked: Send stays disabled", await page.getByLabel("Send", { exact: true }).isDisabled())
  const confirmsSoFar = await page.evaluate(() => (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog.filter(entry => entry.startsWith("confirm:")).length)
  check("blocked: no confirmation was sent for the custom tool", confirmsSoFar === 2, `confirms=${confirmsSoFar}`)
  await noOverflow(page, "desktop blocked")
  await page.screenshot({ path: join(shots, "desktop-blocked.png") })

  // ---- desktop: an imported A2A peer in the same Bots list --------------------
  const smokeLog = () => page.evaluate(() => (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog)
  check("a2a: the peer row carries the A2A kind badge", (await page.locator(".bot-row", { hasText: "Peer" }).locator(".bot-kind").textContent()) === "A2A")
  check("a2a: the import entry is visible", await page.getByLabel("Import agent", { exact: true }).isVisible())
  await tabs.getByRole("button", { name: "A2A", exact: true }).click()
  check("a2a: directory filter only shows the imported peer", await page.locator(".bot-row").count() === 1
    && await page.locator(".bot-row", { hasText: "Peer" }).isVisible())
  await page.getByLabel("Search bots").focus()
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await page.locator(".peer-connection").waitFor()
  check("a2a: technical details are collapsed by default", await page.locator(".peer-connection dl").isHidden())
  await page.locator(".peer-connection summary").click()
  check("a2a: details show only the display host", await page.locator(".peer-connection dl").isVisible()
    && !(await page.locator(".peer-connection dl").textContent())?.includes("://"))
  const updatePeer = page.locator(".peer-connection").getByRole("button", { name: "Update connection" })
  await updatePeer.focus()
  await updatePeer.click()
  const updateDialog = page.getByRole("dialog", { name: "Update connection" })
  await updateDialog.waitFor()
  check("a2a: address update explains the effect on existing chats", await updateDialog.getByText(/keeps its chats/).isVisible())
  await page.keyboard.press("Escape")
  await updateDialog.waitFor({ state: "detached" })
  check("a2a: Escape restores focus on the originating peer", await updatePeer.evaluate(button => button === document.activeElement))
  await tabs.getByRole("button", { name: "Bots", exact: true }).click()
  await page.locator(".qca-placeholder").getByText("No conversations yet.", { exact: true }).waitFor()
  await page.locator(".qca-placeholder").getByRole("button", { name: "New conversation" }).click()
  await page.locator(".timeline-empty").waitFor()
  await composer.fill("Hello over A2A")
  await page.getByLabel("Send", { exact: true }).click()
  await page.locator(".bubble-agent", { hasText: "Peer answer to: Hello over A2A" }).waitFor({ timeout: 5000 })
  await page.locator(".chat-head-status").filter({ hasText: "Ready" }).waitFor({ timeout: 5000 })
  check("a2a: the streamed committed answer completes the turn", (await page.locator(".chat-head-status").textContent())?.includes("Ready") === true)
  check("a2a: no approval card is offered", await page.locator(".approval").count() === 0)
  check("a2a: the send went through the vendored backend", (await smokeLog()).some(line => line.startsWith("a2aStart:a2a-peer")))
  await page.screenshot({ path: join(shots, "desktop-a2a.png") })

  // Reopen: leave the conversation and come back; the task snapshot reconciles once.
  await page.locator(".bot-row", { hasText: "Atlas" }).click()
  await page.getByText("Summarize the launch plan").waitFor()
  await page.locator(".bot-row", { hasText: "Peer" }).click()
  await page.locator(".bubble-agent", { hasText: "Peer answer to: Hello over A2A" }).waitFor({ timeout: 5000 })
  check("a2a: reopen reconciles without duplicating the answer", await page.locator(".bubble-agent", { hasText: "Peer answer to: Hello over A2A" }).count() === 1)
  check("a2a: reopen read the task snapshot", (await smokeLog()).some(line => line.startsWith("a2aGet:")))

  // Foreground: becoming visible / regaining focus reconciles the open a2a run
  // without a manual Refresh — one snapshot read even when both events arrive.
  const getsBeforeForeground = (await smokeLog()).filter(line => line.startsWith("a2aGet:")).length
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"))
    window.dispatchEvent(new Event("focus"))
  })
  await page.waitForFunction(count => (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog.filter(line => line.startsWith("a2aGet:")).length > count, getsBeforeForeground)
  await page.waitForTimeout(200)
  const getsAfterForeground = (await smokeLog()).filter(line => line.startsWith("a2aGet:")).length
  check("a2a: foreground reconciles the open run exactly once", getsAfterForeground === getsBeforeForeground + 1, `gets=${getsAfterForeground}`)
  check("a2a: foreground reconcile never duplicates the answer", await page.locator(".bubble-agent", { hasText: "Peer answer to: Hello over A2A" }).count() === 1)

  // Cancel a running task through the backend.
  await composer.fill("Slow task")
  await page.getByLabel("Send", { exact: true }).click()
  await page.getByRole("button", { name: "Cancel", exact: true }).waitFor({ timeout: 5000 })
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await page.locator(".chat-head-status").filter({ hasText: "Cancelled" }).waitFor({ timeout: 5000 })
  check("a2a: Cancel ends the running task", (await page.locator(".chat-head-status").textContent())?.includes("Cancelled") === true)
  check("a2a: cancel went through the backend", (await smokeLog()).some(line => line.startsWith("a2aCancel:")))
  await noOverflow(page, "desktop a2a")

  // Import sheet: desktop offers only supported actions.
  await page.getByLabel("Import agent", { exact: true }).click()
  const importDialog = page.getByRole("dialog", { name: "Import agent" })
  await importDialog.waitFor()
  check("a2a: desktop offers Paste without a camera action", await importDialog.getByRole("button", { name: "Scan QR" }).count() === 0
    && await importDialog.getByRole("button", { name: "Paste connection" }).isVisible())
  await importDialog.getByRole("button", { name: "Paste connection" }).click()
  await importDialog.waitFor({ state: "detached", timeout: 5000 })
  await page.locator(".bot-row", { hasText: "Pasted" }).waitFor()
  check("a2a: Paste imports a working row", await page.locator(".bot-row", { hasText: "Pasted" }).count() === 1)
  await noOverflow(page, "desktop a2a imported")

  // Removing the imported peer clears its row and conversations.
  await page.locator(".bot-row", { hasText: "Pasted" }).click()
  await page.getByRole("button", { name: "Remove agent" }).click()
  await page.locator(".remove-peer").getByRole("button", { name: "Cancel" }).click()
  check("a2a: cancelling keeps the peer and its key", !(await smokeLog()).includes("a2aRemove:a2a-pasted"))
  await page.getByRole("button", { name: "Remove agent" }).click()
  await page.getByRole("button", { name: "Confirm removal" }).click()
  await page.locator(".bot-row", { hasText: "Pasted" }).waitFor({ state: "detached" })
  check("a2a: removing the peer clears its row", await page.locator(".bot-row", { hasText: "Pasted" }).count() === 0)
  check("a2a: removal went through the adapter", (await smokeLog()).includes("a2aRemove:a2a-pasted"))

  // ---- desktop: account panel focus trap + region race -----------------------
  await page.locator(".account-chip").click()
  await page.getByRole("dialog", { name: "QCA account" }).waitFor()
  check("account: initial focus lands inside the panel", await focusInDialog(page))
  await page.getByRole("button", { name: "Disconnect", exact: true }).click()
  await page.getByRole("dialog", { name: "Confirm account change" }).waitFor()
  await page.keyboard.press("Escape")
  check("account: Escape cancels only the pending disconnect",
    await page.getByRole("dialog", { name: "QCA account" }).isVisible()
    && await page.getByRole("button", { name: "Disconnect", exact: true }).isVisible())
  const chinaConnect = page.getByRole("dialog", { name: "QCA account" }).getByRole("button", { name: "Connect Qoder" })
  check("account: an unavailable credential still offers an enabled Connect", await chinaConnect.count() === 1 && await chinaConnect.isEnabled())
  for (let i = 0; i < 8; i++) await page.keyboard.press("Tab")
  check("account: Tab cycles inside the panel", await focusInDialog(page))
  for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+Tab")
  check("account: Shift+Tab wraps inside the panel", await focusInDialog(page))
  await page.setViewportSize({ width: 1000, height: 800 })
  await page.locator('.qca[data-layout="tablet"]').waitFor()
  check("account: a resize never pulls focus back to the background", await focusInDialog(page))
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.locator('.qca[data-layout="desktop"]').waitFor()
  await page.screenshot({ path: join(shots, "desktop-account.png") })
  // China's catalog is slow on purpose: switching back must win the race.
  await page.locator('input[name="qca-region"]').nth(1).check()
  await page.locator('input[name="qca-region"]').nth(0).check()
  await page.getByRole("button", { name: "Done" }).click()
  await page.getByRole("dialog", { name: "QCA account" }).waitFor({ state: "detached" })
  check("account: closing restores focus to the account chip", await page.evaluate(() => document.activeElement?.classList.contains("account-chip") === true))
  await page.waitForTimeout(1200)
  check("region: a late China catalog never replaces Global", await page.locator(".bot-row").count() === 4
    && await page.locator(".bot-row", { hasText: "Yuan" }).count() === 0)
  await page.locator(".bot-row", { hasText: "Atlas" }).click()
  await page.getByText("Summarize the launch plan").waitFor()

  // ---- tablet: two columns, inspector on demand ------------------------------
  await page.setViewportSize({ width: 900, height: 800 })
  await page.locator('.qca[data-layout="tablet"]').waitFor()
  check("tablet: bots + chat, inspector closed", await page.locator(".botlist").isVisible()
    && await page.locator(".chat").isVisible() && await page.locator(".inspector").count() === 0)
  await page.getByLabel("Bot details").click()
  await page.locator(".inspector-drawer .inspector").waitFor()
  check("tablet: inspector opens as a drawer", await page.locator(".inspector-drawer .session-row").count() === 2)
  await noOverflow(page, "tablet drawer")
  await page.screenshot({ path: join(shots, "tablet-drawer.png") })
  await page.keyboard.press("Escape")
  await page.locator(".inspector-drawer").waitFor({ state: "detached" })
  check("tablet: Escape closes the drawer", true)
  await noOverflow(page, "tablet")
  await page.screenshot({ path: join(shots, "tablet.png") })

  // The a2a conversation fits the tablet layout too.
  await page.locator(".bot-row", { hasText: "Peer" }).click()
  await page.locator(".bubble-agent", { hasText: "Peer answer to: Hello over A2A" }).waitFor({ timeout: 5000 })
  await noOverflow(page, "tablet a2a")
  await page.locator(".bot-row", { hasText: "Atlas" }).click()
  await page.getByText("Summarize the launch plan").waitFor()

  // ---- phone: one level at a time --------------------------------------------
  await page.setViewportSize({ width: 430, height: 932 })
  await page.locator('.qca[data-layout="phone"]').waitFor()
  check("phone: chat level only", await page.locator(".chat").isVisible() && await page.locator(".botlist").count() === 0)
  await page.getByLabel("Back to Bots").click()
  await page.locator(".botlist").waitFor()
  const botsBox = await page.locator(".botlist").boundingBox()
  check("phone: Bots level fills the viewport from the top", botsBox !== null && botsBox.y < 4 && botsBox.height > 920, JSON.stringify(botsBox))
  check("phone: back returns to the Bots level", await page.locator(".chat").count() === 0)
  await noOverflow(page, "phone bots")
  await page.screenshot({ path: join(shots, "phone-bots.png") })

  await page.locator(".bot-row", { hasText: "Nova" }).click()
  await page.locator(".qca-placeholder").getByText("No conversations yet.", { exact: true }).waitFor()
  check("phone: session-less bot shows a real empty state", true)
  await page.locator(".qca-placeholder").getByRole("button", { name: "New conversation" }).click()
  const conversationDialog = page.getByRole("dialog", { name: "New conversation" })
  await conversationDialog.getByLabel(/^Model/).selectOption("ultimate")
  await conversationDialog.getByLabel(/^Reasoning effort/).selectOption("high")
  await conversationDialog.getByRole("button", { name: "Start conversation" }).click()
  check("phone: the chosen model and reasoning effort apply to the new session", await page.evaluate(() =>
    (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog.includes("sessionModel:qca-nova:ultimate:high")))
  await page.locator(".timeline-empty").waitFor()
  await page.getByText("Session model override", { exact: true }).waitFor()
  check("phone: the open conversation shows the override Qoder reported", await page.locator(".chat-session-model").textContent().then(value => value?.includes("ultimate · Reasoning high") === true))
  check("phone: new conversation opens an empty timeline", await page.locator(".timeline-empty").count() === 1)
  await composer.fill("Hello Nova")
  await page.getByLabel("Send", { exact: true }).click()
  await page.locator(".bubble-agent", { hasText: "Hi! I write release notes from merged changes." }).waitFor({ timeout: 5000 })
  await page.locator(".chat-head-status").filter({ hasText: "Ready" }).waitFor({ timeout: 5000 })
  check("phone: streamed reply completes", (await page.locator(".chat-head-status").textContent())?.includes("Ready") === true)
  await noOverflow(page, "phone chat")
  await page.screenshot({ path: join(shots, "phone-chat.png") })

  // New bot dialog renders and closes cleanly at phone size.
  await page.getByLabel("Back to Bots").click()
  await page.getByLabel("New bot", { exact: true }).click()
  await page.getByRole("dialog", { name: "New bot" }).waitFor()
  check("phone: New bot dialog offers name, purpose and defaults", await page.getByLabel("Name", { exact: true }).isVisible()
    && await page.getByLabel("Runs as").isVisible() && await page.getByLabel(/^Environment/).isVisible())
  check("phone: New bot dialog takes initial focus", await focusInDialog(page))
  await noOverflow(page, "phone dialog")
  await page.screenshot({ path: join(shots, "phone-dialog.png") })
  await page.keyboard.press("Escape")
  await page.getByRole("dialog", { name: "New bot" }).waitFor({ state: "detached" })

  // ---- phone: create a bot end to end ----------------------------------------
  await page.getByLabel("New bot", { exact: true }).click()
  await page.getByRole("dialog", { name: "New bot" }).waitFor()
  await page.getByLabel("Name", { exact: true }).fill("Scout")
  await page.getByLabel("What should it do?").fill("Finds things worth reading")
  await page.getByRole("button", { name: "New cloud environment" }).click()
  await page.getByLabel("New cloud environment name").fill("Development")
  await page.getByLabel("Cursor Origin CLI (includes Git)").check()
  check("phone: Origin preinstall includes Git", await page.getByRole("checkbox", { name: "Git", exact: true }).isChecked())
  await page.getByRole("button", { name: "Create environment", exact: true }).click()
  const environmentSelect = page.getByRole("dialog", { name: "New bot" }).getByLabel(/^Environment/)
  await environmentSelect.locator("option", { hasText: "Development" }).waitFor({ state: "attached" })
  check("phone: the new environment is selected", await environmentSelect.locator("option:checked").textContent() === "Development")
  const newBotDialog = page.getByRole("dialog", { name: "New bot" })
  await newBotDialog.getByLabel(/^Model/).selectOption("ultimate")
  await newBotDialog.getByLabel(/^Reasoning effort/).selectOption("high")
  await newBotDialog.getByRole("button", { name: "Create bot" }).click()
  await page.getByRole("dialog", { name: "New bot" }).waitFor({ state: "detached", timeout: 8000 })
  await page.locator(".timeline-empty").waitFor({ timeout: 8000 })
  check("phone: starting model and effort go to Bot creation", await page.evaluate(() => (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog.includes("startingModel:ultimate:high")))
  check("phone: created bot opens its first conversation", (await page.locator(".chat-head-name").textContent()) === "Scout")
  check("phone: a brand-new conversation reads No activity yet", (await page.locator(".chat-head-status").textContent())?.includes("No activity yet") === true)
  await noOverflow(page, "phone created bot")
  await page.screenshot({ path: join(shots, "phone-created.png") })

  // ---- a delayed create must never change the conversation of another Bot ----
  await page.setViewportSize({ width: 1280, height: 800 })
  const atlas = page.locator(".bot-row", { hasText: "Atlas" })
  const scout = page.locator(".bot-row", { hasText: "Scout" })
  const newConversation = page.locator(".chat-head-actions").getByRole("button", { name: "New conversation", exact: true })
  const armCreate = () => page.evaluate(() => { (window as unknown as { __qcaSmokeCreate: { hold: boolean } }).__qcaSmokeCreate.hold = true })
  const finishCreate = (error?: string) => page.evaluate(error => {
    const fixture = (window as unknown as { __qcaSmokeCreate: { settle?: (error?: string) => void } }).__qcaSmokeCreate
    if (fixture.settle === undefined) throw new Error("No held conversation creation.")
    fixture.settle(error)
  }, error)
  const lastAttach = () => page.evaluate(() => (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog.findLast(line => line.startsWith("attach:")))
  const scoutSession = await lastAttach()
  await atlas.click()
  await page.getByText("Summarize the launch plan").waitFor()
  await armCreate()
  await newConversation.click()
  await conversationDialog.getByLabel(/^Model/).selectOption("ultimate")
  await conversationDialog.getByLabel(/^Reasoning effort/).selectOption("high")
  await conversationDialog.getByRole("button", { name: "Start conversation" }).click()
  await scout.click()
  await page.locator(".timeline-empty").waitFor()
  await finishCreate()
  await page.waitForFunction(() => !(window as unknown as { __qcaSmokeCreate: { settle?: unknown } }).__qcaSmokeCreate.settle)
  await composer.fill("This is for Scout")
  await page.getByLabel("Send", { exact: true }).click()
  const actualSend = await page.evaluate(() => (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog.findLast(line => line.startsWith("send:")))
  check("create: a late success does not send Scout's draft to Atlas", scoutSession !== undefined && actualSend === scoutSession.replace("attach:", "send:"))
  await atlas.click()
  await page.locator(".inspector .session-row").nth(2).waitFor()

  const refusal = "Atlas conversation creation timed out."
  await armCreate()
  await newConversation.click()
  await conversationDialog.getByLabel(/^Model/).selectOption("ultimate")
  await conversationDialog.getByLabel(/^Reasoning effort/).selectOption("high")
  await conversationDialog.getByRole("button", { name: "Start conversation" }).click()
  await scout.click()
  await finishCreate(refusal)
  await page.waitForFunction(() => !(window as unknown as { __qcaSmokeCreate: { settle?: unknown } }).__qcaSmokeCreate.settle)
  await atlas.click()
  await page.locator(".chat").getByText(refusal, { exact: true }).waitFor()
  await scout.click()
  check("create: a late refusal does not show in Scout", await page.getByText(refusal, { exact: true }).count() === 0)
  await atlas.click()
  await page.locator(".chat-head-actions").getByRole("button", { name: "Retry new conversation" }).click()
  check("create: retry retains the failed model and effort", await conversationDialog.getByLabel(/^Model/).inputValue() === "ultimate"
    && await conversationDialog.getByLabel(/^Reasoning effort/).inputValue() === "high")
  await conversationDialog.getByRole("button", { name: "Retry", exact: true }).click()
  const submissions = await page.evaluate(() => (window as unknown as { __qcaSmokeCreate: { submissions: string[] } }).__qcaSmokeCreate.submissions.slice(-2))
  check("create: retry in the originating bot reuses the submission key", submissions.length === 2 && submissions[0] === submissions[1])
  await page.locator(".timeline-empty").waitFor()

  // A cloud Agent Card may resolve after the user has chosen another workspace Bot.
  const collaboration = page.getByRole("button", { name: "Open private collaboration", exact: true })
  await collaboration.click()
  await scout.click()
  await page.evaluate(() => (window as unknown as { __finishNavigation: () => void }).__finishNavigation())
  await page.waitForFunction(() => !("__finishNavigation" in window))
  await collaboration.click()
  const scoutId = await page.evaluate(() => (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog.find(line => line.startsWith("createdBot:Scout:"))!.split(":")[2]!)
  await page.waitForFunction(id => (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog.includes(`collaboration:open:${id}`), scoutId)
  const navigated = await page.evaluate(() => (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog.filter(line => line.startsWith("collaboration:open:")))
  check("private collaboration: only the currently selected Bot opens", JSON.stringify(navigated) === JSON.stringify([`collaboration:open:${scoutId}`]), JSON.stringify(navigated))
  await page.locator(".bot-row", { hasText: "Nova" }).click()
  await collaboration.click()
  await page.getByText("Connect Nova under Local agents → Import Agent → Qoder Cloud Agent.").waitFor()
  await atlas.click()
  check("private collaboration: setup guidance belongs to the originating Bot", await page.getByText("Connect Nova under Local agents", { exact: false }).count() === 0)

  // ---- phone (500): the a2a conversation still fits ---------------------------
  await page.setViewportSize({ width: 500, height: 900 })
  await page.locator('.qca[data-layout="phone"]').waitFor()
  await page.getByLabel("Back to Bots").click()
  await page.locator(".bot-row", { hasText: "Peer" }).click()
  await page.locator(".bubble-agent", { hasText: "Peer answer to: Hello over A2A" }).waitFor({ timeout: 5000 })
  check("phone 500: the a2a answer reads exactly once", await page.locator(".bubble-agent", { hasText: "Peer answer to: Hello over A2A" }).count() === 1)
  await noOverflow(page, "phone a2a")
  await page.screenshot({ path: join(shots, "phone-a2a.png") })

  // ---- first frame: a fresh phone page never paints desktop -------------------
  const phonePage = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const phoneErrors: string[] = []
  phonePage.on("console", message => { if (message.type() === "error") phoneErrors.push(message.text()) })
  phonePage.on("pageerror", error => phoneErrors.push(String(error)))
  await installIme(phonePage)
  await phonePage.addInitScript(installFixture)
  await phonePage.addInitScript(installLayoutRecorder)
  await phonePage.goto(pathToFileURL(pagePath).href)
  await phonePage.locator(".bot-row").first().waitFor()
  const layouts = await phonePage.evaluate(() => (window as unknown as { __qcaLayouts: string[] }).__qcaLayouts)
  check("first frame: phone opens as phone, never desktop", layouts.length > 0 && layouts.every(value => value === "phone"), JSON.stringify(layouts))
  check("first frame: Bots level only, no chat or inspector", await phonePage.locator(".botlist").isVisible()
    && await phonePage.locator(".chat").count() === 0 && await phonePage.locator(".inspector").count() === 0)
  await noOverflow(phonePage, "phone first frame")
  await phonePage.screenshot({ path: join(shots, "phone-first-frame.png") })
  check("first frame: no console errors", phoneErrors.length === 0, phoneErrors.join(" | "))
  await phonePage.locator(".bot-row", { hasText: "Atlas" }).click()
  await phonePage.getByText("Summarize the launch plan").waitFor()
  await phonePage.setViewportSize({ width: 320, height: 400 })
  await noOverflow(phonePage, "phone with keyboard")
  await phonePage.getByLabel("Message", { exact: true }).fill("Line one")
  await phonePage.getByLabel("Message", { exact: true }).press("Enter")
  check("phone: Return inserts a newline", (await phonePage.getByLabel("Message", { exact: true }).inputValue()) === "Line one\n")
  await phonePage.close()

  // ---- the built-in input method, forced on so the host platform does not decide -
  const imePage = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const imeErrors: string[] = []
  imePage.on("console", message => { if (message.type() === "error") imeErrors.push(message.text()) })
  imePage.on("pageerror", error => imeErrors.push(String(error)))
  await installIme(imePage)
  await imePage.addInitScript(() => localStorage.setItem("flybots.web-ime.enabled.v1", "on"))
  await imePage.addInitScript(installFixture)
  await imePage.goto(pathToFileURL(pagePath).href)
  await imePage.locator(".bot-row", { hasText: "Atlas" }).click()
  const imeField = imePage.getByLabel("Message", { exact: true })
  const candidate = imePage.locator(".ime-candidate")
  await imeField.click()
  await imePage.keyboard.type("nihao")
  await candidate.filter({ hasText: "你好" }).first().waitFor()
  check("ime: the candidate panel is themed and on screen", await imePage.locator(".ime-panel").evaluate(panel => {
    const box = panel.getBoundingClientRect()
    return getComputedStyle(panel).backgroundColor !== "rgba(0, 0, 0, 0)" && box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth
  }))
  await imePage.screenshot({ path: join(shots, "desktop-ime.png") })
  await imePage.keyboard.press("Space")
  check("ime: pinyin types Chinese in the composer", (await imeField.inputValue()) === "你好", await imeField.inputValue())
  await imePage.keyboard.type("hello")
  await candidate.first().waitFor()
  await imePage.keyboard.press("Enter")
  check("ime: Enter ends a composition without sending", (await imeField.inputValue()) === "你好hello", await imeField.inputValue())
  await imeField.fill("")
  await imePage.keyboard.press("Control+]")
  // The wubi index loads on this first switch, and letters typed before it is ready go in as they are.
  for (let i = 0; i < 50 && await candidate.count() === 0; i += 1) {
    await imeField.fill("")
    await imePage.keyboard.type("w")
    await imePage.waitForTimeout(100)
  }
  await imePage.keyboard.type("qvb")
  await candidate.filter({ hasText: "你好" }).first().waitFor()
  await imePage.keyboard.press("Space")
  check("ime: wubi types Chinese in the composer", (await imeField.inputValue()) === "你好", await imeField.inputValue())
  await imeField.fill("")
  await imePage.getByRole("button", { name: "New bot", exact: true }).first().click()
  const nameField = imePage.locator(".qdialog").getByPlaceholder("e.g. Research Scout")
  await nameField.click()
  await imePage.keyboard.type("wqvb")
  await candidate.first().waitFor()
  check("ime: the candidate panel draws above a dialog", await imePage.locator(".ime-panel").evaluate(panel => {
    const box = panel.getBoundingClientRect()
    return panel.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
  }))
  await imePage.screenshot({ path: join(shots, "desktop-ime-dialog.png") })
  await imePage.keyboard.press("Escape")
  await candidate.first().waitFor({ state: "detached" })
  check("ime: Escape drops the composition and keeps the dialog", await nameField.isVisible() && (await nameField.inputValue()) === "")
  await imePage.keyboard.press("Escape")
  await nameField.waitFor({ state: "detached" })
  check("ime: no console errors", imeErrors.length === 0, imeErrors.join(" | "))
  await imePage.close()

  // End on a QCA conversation so the live-stream invariant below reads one open
  // QCA stream (the a2a section above left the a2a peer selected).
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.locator('.qca[data-layout="desktop"]').waitFor()
  await page.locator(".bot-row", { hasText: "Atlas" }).click()
  await page.locator(".chat-head-name").filter({ hasText: "Atlas" }).waitFor()
  await page.waitForFunction(() => {
    const log = (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog
    return log.filter(entry => entry.startsWith("attach:")).length - log.filter(entry => entry.startsWith("detach:")).length === 1
  })

  // ---- stream hygiene + console ----------------------------------------------
  const log = await page.evaluate(() => (window as unknown as { __qcaSmokeLog: string[] }).__qcaSmokeLog)
  const attaches = log.filter(entry => entry.startsWith("attach:")).length
  const detaches = log.filter(entry => entry.startsWith("detach:")).length
  check("gateway: exactly one live stream after all the switching", attaches - detaches === 1, `attach=${attaches} detach=${detaches}`)
  const a2aAttaches = log.filter(entry => entry.startsWith("a2aAttach:")).length
  const a2aDetaches = log.filter(entry => entry.startsWith("a2aDetach:")).length
  check("a2a: no live run stream left after all the switching", a2aAttaches > 0 && a2aAttaches === a2aDetaches, `attach=${a2aAttaches} detach=${a2aDetaches}`)
  check("gateway: history paged before attaching", log.findIndex(entry => entry.startsWith("history:")) < log.findIndex(entry => entry.startsWith("attach:")))
  check("no console errors or page errors", consoleErrors.length === 0, consoleErrors.join(" | "))
} finally {
  await browser.close()
}

if (failures.length > 0) { console.error(`\n${failures.length} check(s) failed`); process.exit(1) }
console.log("\nqca-ui smoke passed")