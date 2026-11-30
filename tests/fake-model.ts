// A scripted local OpenAI-compatible endpoint (`/v1/chat/completions`, streaming and not) that stands in for a real model in
// tests/integration-real-model-plumbing.test.ts. It is NOT a model: it recognises the test's fixed sentences and answers with the tool calls a
// competent model would make, so that the flow's plumbing (Add a model, creation, run driver, Change polling, approve/undo/reject, leak scan) runs
// without a key. It proves nothing about how a real model follows the onboarding note or the tool surface.
import { appendFileSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"

interface Message { role: string; content?: unknown; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>; tool_call_id?: string }
interface Request { model?: string; stream?: boolean; messages: Message[]; tools?: Array<{ function: { name: string } }> }

export interface FakeModel { url: string; requests: number; stop(): void }

/** The sentences a group-memory test says to make the scripted model call `memory_note` (a note, or with `pin: true` a proposal for the room's pinboard) in a group turn. */
export const NOTE_SENTINEL = "NOTE-PLEASE"
export const PIN_SENTINEL = "PIN-PLEASE"
/** What the scripted model notes and proposes (tests/integration-group-memory.test.ts asserts these come back through the app). */
export const SCRIPTED_NOTE = "Team convention: builds use bun, not npm"
export const SCRIPTED_PIN = "The release window is Wednesday afternoon"
/** A group whose transcript carries this word makes the scripted model take a moment per call, so a free conversation is still running when a test presses Stop. */
export const SLOW_SENTINEL = "SLOW-PLEASE"
const SLOW_MS = 1_500

const text = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => (typeof part === "object" && part !== null && "text" in part ? String((part as { text: unknown }).text) : "")).join("\n") : "")

/** VoxLoom names control tools `voxloom_admin_<tool>_<12 hex>`. */
const toolNamed = (request: Request, name: string): string | undefined => request.tools?.map((t) => t.function.name).find((n) => new RegExp(`^voxloom_admin_${name}_[0-9a-f]{12}$`, "u").test(n))

/** The checked answer a final-delivery pass is asked to restate (the same helper VoxLoom's own tests use). */
function checkedAnswer(request: Request): string | null {
  const last = request.messages.findLast((message) => message.role === "user")
  if (typeof last?.content !== "string") return null
  try { const value = JSON.parse(last.content) as { checked_task_answer?: unknown }; return typeof value?.checked_task_answer === "string" ? value.checked_task_answer : null } catch { return null }
}

export function startFakeModel(options: { selfName: string; log?: string }): FakeModel {
  if (options.log !== undefined) mkdirSync(dirname(options.log), { recursive: true })
  const state = { requests: 0 }
  /** The final delivery of a group turn is a second model call (no tools) that rephrases the checked answer: hand it back as it is, as the engine's own tests do. */
  const delivery = (request: Request): string | null => {
    for (const message of request.messages) {
      const raw = text(message.content)
      if (!raw.includes("checked_task_answer")) continue
      try {
        const task = JSON.parse(raw) as { objective?: string; checked_task_answer?: string }
        if (task.objective?.includes("a member of the group chat") && typeof task.checked_task_answer === "string") return task.checked_task_answer
      } catch { /* not a task document */ }
    }
    return null
  }
  const decide = (request: Request): { content: string } | { call: { name: string; args: unknown } } => {
    const last = request.messages.map((m, i) => ({ m, i })).filter(({ m }) => m.role === "user").at(-1)
    const ask = text(last?.m.content)
    const trail = request.messages.slice((last?.i ?? 0) + 1)
    const results = trail.filter((m) => m.role === "tool").map((m) => text(m.content))
    const done = (label: string): { content: string } => ({ content: label })
    const agentRow = (name: string): { ref: string; revision: number } | null => {
      const raw = results.find((r) => r.includes(name))
      if (raw === undefined) return null
      try {
        const parsed = JSON.parse(raw) as unknown
        const rows: Array<Record<string, any>> = JSON.parse(JSON.stringify(parsed), (_k, v) => v) as never
        const find = (node: unknown): { ref: string; revision: number } | null => {
          if (Array.isArray(node)) { for (const item of node) { const hit = find(item); if (hit) return hit } return null }
          if (node !== null && typeof node === "object") {
            const o = node as Record<string, any>
            if (o.name === name && typeof o.ref === "string" && typeof o.revision === "number") return { ref: o.ref, revision: o.revision }
            for (const v of Object.values(o)) { const hit = find(v); if (hit) return hit }
          }
          return null
        }
        void rows
        return find(parsed)
      } catch { return null }
    }
    const viaAgents = (name: string, tool: string, args: (row: { ref: string; revision: number }) => Record<string, unknown>): { content: string } | { call: { name: string; args: unknown } } => {
      const row = agentRow(name)
      if (row === null) return trail.length > 0 ? done(`I could not find ${name}.`) : { call: { name: toolNamed(request, "list_agents") ?? "list_agents", args: {} } }
      const target = toolNamed(request, tool) ?? tool
      const called = trail.some((m) => m.tool_calls?.some((c) => c.function.name === target))
      return called ? done("Done.") : { call: { name: target, args: args(row) } }
    }
    const proposal = /propose creating an Agent named "([^"]+)" on "([^"]+)"/u.exec(ask)
    if (proposal !== null) {
      // The Agent's own proposal to create an Agent, naming a machine (`agentPlacement`): whichever tool of the run is the self door's propose_create_agent.
      const target = request.tools?.map((t) => t.function.name).find((n) => /propose_create_agent/u.test(n))
      if (target === undefined) return done(`no propose_create_agent tool among: ${(request.tools ?? []).map((t) => t.function.name).join(", ")}`)
      const called = trail.some((m) => m.tool_calls?.some((c) => c.function.name === target))
      return called ? done("Proposed.") : { call: { name: target, args: { name: proposal[1], placement: proposal[2] } } }
    }
    const rename = /rename yourself to "([^"]+)"/u.exec(ask)
    const removal = /delete the Agent named "([^"]+)"/u.exec(ask)
    if (/get to know me/u.test(ask)) return done("Nice to meet you. What is your name, and how should I address you?")
    if (/My name is Mei Lin/u.test(ask)) {
      return viaAgents(options.selfName, "update_agent", (row) => ({ ref: row.ref, expectedRevision: row.revision, instructions: "You are Pilot, the personal planning Agent of Mei Lin, who prefers to be called Mei. You help Mei plan her work week: calendar, priorities and short summaries. Answer in plain text, in no more than five lines, with the next action first, and never use emoji." }))
    }
    if (rename !== null) return viaAgents(options.selfName, "update_agent", (row) => ({ ref: row.ref, expectedRevision: row.revision, name: rename[1] }))
    if (removal !== null) return viaAgents(removal[1]!, "delete_agent", (row) => ({ ref: row.ref, expectedRevision: row.revision }))
    if (/second model provider/u.test(ask)) {
      const searched = trail.some((m) => m.tool_calls?.some((c) => c.function.name === toolNamed(request, "search")))
      const invoked = trail.some((m) => m.tool_calls?.some((c) => c.function.name === toolNamed(request, "invoke")))
      if (invoked) return done("I asked for the provider to be added; you will be asked for the key when you approve.")
      if (!searched) return { call: { name: toolNamed(request, "search") ?? "search", args: { query: "add a model provider", area: "models" } } }
      return { call: { name: toolNamed(request, "invoke") ?? "invoke", args: { tool: "add_model_provider", args: { providerId: "backup-provider", label: "Backup", baseUrl: "https://backup.example.invalid/v1", apiFormat: "openai", models: ["backup-1"] } } } }
    }
    // Group memory (SDK 1.4.20): a group turn that says NOTE-PLEASE or PIN-PLEASE calls the engine's own `memory_note` (a note for the Agent's notebook of the
    // group, or, with `pin: true`, a proposal for the room's pinboard). Once per conversation: the tool result ends the turn with a short answer.
    const joined = JSON.stringify(request.messages)
    if (/a member of the group chat/u.test(joined)) {
      const noteTool = request.tools?.map((t) => t.function.name).find((n) => /agent.?self.*memory.?note/iu.test(n))
      // The conversation replays earlier turns' inputs: the newest "Answer message #N" is this turn's.
      const seq = [...joined.matchAll(/Answer message #(\d+) as one message/gu)].at(-1)?.[1]
      if (seq !== undefined && new RegExp(`^#${seq} [^:\\n]+: ROUTE-TO-CLOUD-TEST$`, "mu").test(joined.replace(/\\n/gu, "\n"))) return done("@CloudPeer please review this change.")
      const which = seq === undefined ? null : new RegExp(`^#${seq} [^:\\n]+: (${NOTE_SENTINEL}|${PIN_SENTINEL})`, "mu").exec(joined.replace(/\\n/gu, "\n"))?.[1] ?? null
      if (noteTool !== undefined && which !== null && !request.messages.some((m) => m.role === "tool")) {
        return { call: { name: noteTool, args: which === PIN_SENTINEL ? { text: SCRIPTED_PIN, idempotency_key: `fake-pin-${seq}`, seqs: [Number(seq)], pin: true } : { text: SCRIPTED_NOTE, idempotency_key: `fake-note-${seq}`, seqs: [Number(seq)] } } }
      }
      if (which !== null && request.messages.some((m) => m.role === "tool")) return done("Noted.")
    }
    // A group turn that needs its owner: the Agent asks a question through the engine's own question tool and goes on with the answer (tests/integration-groups.test.ts).
    if (/please ask me which environment/u.test(ask)) {
      const tool = request.tools?.map((t) => t.function.name).find((n) => /ask_user_question/u.test(n))
      if (tool === undefined) return done(`no ask_user_question tool among: ${(request.tools ?? []).map((t) => t.function.name).join(", ")}`)
      const called = trail.some((m) => m.tool_calls?.some((c) => c.function.name === tool))
      return called ? done(`Deployed to ${/staging/u.test(results.join(" ")) ? "staging" : "?"}.`) : { call: { name: tool, args: { prompt: "Which environment?" } } }
    }
    return done("Understood.")
  }

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = await req.text()
      if (options.log !== undefined) appendFileSync(options.log, `${body}\n----\n`)
      const request = JSON.parse(body) as Request
      state.requests += 1
      if (body.includes(SLOW_SENTINEL) && body.includes("a member of the group chat")) await Bun.sleep(SLOW_MS)
      const handed = delivery(request)
      const plain = request.tools === undefined || request.tools.length === 0
      const joinedAll = plain ? JSON.stringify(request.messages) : ""
      // Tool-less passes: the final delivery of a checked answer (a Dream's verdict JSON included) is handed back as it is; the Dream's own judgement of a group's notes
      // (ids c1, c2 ...) gets a structured verdict that all of them are general project facts; the nightly self-review has nothing to say.
      const checked = plain ? checkedAnswer(request) : null
      const decision = handed !== null ? { content: handed }
        : checked !== null ? { content: checked }
        : plain && joinedAll.includes("群聊记忆") ? { content: JSON.stringify({ verdicts: [...new Set([...joinedAll.matchAll(/(?:\\n|^|")(c\d+): /gu)].map((match) => match[1]!))].map((id) => ({ id, kind: "project_fact", general: true, about_other_person_private: false })) }) }
        : plain && joinedAll.includes("每日自省") ? { content: JSON.stringify({ summary: "Nothing to refine.", entries: [] }) }
        : plain ? { content: "Understood." } : decide(request)
      const calls = "call" in decision ? [{ index: 0, id: `call_${state.requests}`, type: "function", function: { name: decision.call.name, arguments: JSON.stringify(decision.call.args) } }] : undefined
      const delta = calls === undefined ? { role: "assistant", content: (decision as { content: string }).content } : { role: "assistant", content: null, tool_calls: calls }
      const finish = calls === undefined ? "stop" : "tool_calls"
      if (request.stream === true) {
        const chunk = (d: unknown, f: string | null = null): string => `data: ${JSON.stringify({ id: "fake", object: "chat.completion.chunk", created: 1, model: request.model, choices: [{ index: 0, delta: d, finish_reason: f }] })}\n\n`
        return new Response(chunk(delta) + chunk({}, finish) + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
      }
      const { tool_calls, ...message } = delta as { tool_calls?: unknown; role: string; content: unknown }
      return Response.json({ id: "fake", object: "chat.completion", created: 1, model: request.model, choices: [{ index: 0, message: calls === undefined ? message : { ...message, tool_calls: (tool_calls as typeof calls)!.map(({ index: _i, ...c }) => c) }, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })
    },
  })
  return { url: `http://127.0.0.1:${server.port}/v1`, get requests() { return state.requests }, stop: () => { void server.stop(true) } }
}
