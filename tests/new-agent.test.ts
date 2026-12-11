// F4b, the main-process side: the starter persona, the setup-interview words, creating an Agent with skills (fakes at the SDK
// boundary), the handlers' setup mode, and the IPC contract of the new channels.
import { describe, expect, test } from "bun:test"
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { AgentCreation, NO_MODEL_CODE, proposalMatches } from "../src/main/agent-creation.ts"
import { effortProposalMatches } from "../src/main/model-catalog.ts"
import { BackendRegistry } from "../src/main/backends.ts"
import { BotsService } from "../src/main/a2a-bots.ts"
import { noDesktop } from "../src/main/desktop.ts"
import { createHandlers } from "../src/main/ipc-handlers.ts"
import { BotKeyStore } from "../src/main/key-store.ts"
import { toChangeView } from "../src/main/project.ts"
import { BundleService } from "../src/main/bundles.ts"
import { Runs } from "../src/main/runs.ts"
import { memorySettingsIo, MAX_ONBOARDING, SettingsStore } from "../src/main/settings.ts"
import { SettingsService } from "../src/main/settings-service.ts"
import { AGENT_NAME_MAX, PURPOSE_MAX, starterPersona } from "../src/main/starter-persona.ts"
import { CHANNELS, CHANNEL_SURFACES, CONTEXT_ITEM_LIMIT, IpcValidationError, MAX_SKILLS, parsers } from "../src/shared/ipc.ts"
import { ONBOARDING_ASK_AGAIN_INPUT, ONBOARDING_FIRST_INPUT, ONBOARDING_INSTRUCTIONS_TOOL, ONBOARDING_NOTE, ONBOARDING_NOTE_LABEL, ONBOARDING_NOTE_MAX } from "../src/shared/onboarding.ts"
import { CONVERSATION_STYLE_LABEL, CONVERSATION_STYLE_NOTE } from "../src/shared/conversation-style.ts"
import { HOUSE_RULES_LABEL, HOUSE_RULES_NOTE } from "../src/shared/house-rules.ts"
import type { NewAgentOutcome, RunStartView, SkillsListOutcome } from "../src/shared/model.ts"
import { secureDeps, changeInfo, FakeA2aBackend, FakeBackend, FakeBot, FakeCreationBackend, runView } from "./fakes.ts"

/** The base conversation style the main process attaches to every VoxLoom run. */
const STYLE = { kind: "note" as const, label: CONVERSATION_STYLE_LABEL, text: CONVERSATION_STYLE_NOTE }
/** The app's rules for skills, tools and credentials, attached the same way. */
const HOUSE = { kind: "note" as const, label: HOUSE_RULES_LABEL, text: HOUSE_RULES_NOTE }

const value = <T>(result: unknown): T => { const r = result as { ok: boolean; value: T; error?: unknown }; if (!r.ok) throw new Error(`not ok: ${JSON.stringify(r.error)}`); return r.value }
const failure = (result: unknown): { code: string; message: string } => { const r = result as { ok: boolean; error: { code: string; message: string } }; if (r.ok) throw new Error("expected a failure"); return r.error }

describe("the starter persona", () => {
  test("is built from the name and the purpose, neutral, one place", () => {
    const text = starterPersona("Scout", "Help me plan trips")
    expect(text).toContain("You are Scout, a personal Agent working for your owner.")
    expect(text).toContain("What your owner wants you for: Help me plan trips")
    expect(text).toContain("Never ask your owner for passwords")
    expect(text.length).toBeLessThan(1_500)
  })
  test("without a purpose there is no purpose line; a multi-line input becomes one line and is bounded", () => {
    expect(starterPersona("Scout", undefined)).not.toContain("wants you for")
    expect(starterPersona("Scout", "   ")).not.toContain("wants you for")
    const odd = starterPersona("Sc\nout", `a\n\n  b\t${"x".repeat(500)}`)
    expect(odd).toContain("You are Sc out,")
    const line = odd.split("\n").find((l) => l.startsWith("What your owner"))!
    expect(line.length).toBeLessThanOrEqual("What your owner wants you for: ".length + PURPOSE_MAX)
    expect(starterPersona("n".repeat(500), undefined).split("\n")[0]!.length).toBeLessThanOrEqual(AGENT_NAME_MAX + 60)
  })
})

describe("the setup interview words", () => {
  test("the note names the tool, asks for the full instructions, teaches layered setup, never asks for secrets, and is bounded", () => {
    expect(ONBOARDING_INSTRUCTIONS_TOOL).toBe("update_agent")
    expect(ONBOARDING_NOTE).toContain("update_agent")
    expect(ONBOARDING_NOTE).toContain("instructions")
    expect(ONBOARDING_NOTE).toContain("memory tools")
    expect(ONBOARDING_NOTE).toContain("Skills")
    expect(ONBOARDING_NOTE).toContain("Routines")
    expect(ONBOARDING_NOTE).toContain("source")
    expect(ONBOARDING_NOTE).toContain("in the language the owner writes in")
    expect(ONBOARDING_NOTE).toContain("Never ask for passwords, API keys, tokens or other secrets")
    expect(ONBOARDING_NOTE).toContain("secure window")
    expect(ONBOARDING_NOTE).toContain("never in chat")
    expect(ONBOARDING_NOTE).toContain("approves or rejects")
    expect(ONBOARDING_NOTE).toContain("configured")
    expect(ONBOARDING_NOTE).toContain("verified")
    expect(ONBOARDING_NOTE).toContain("blocked")
    expect(ONBOARDING_NOTE.length).toBeLessThanOrEqual(ONBOARDING_NOTE_MAX)
    expect(ONBOARDING_NOTE_MAX).toBeLessThan(CONTEXT_ITEM_LIMIT)
    // The only sentences that mention a secret are the ones that forbid asking for it or route to the secure window.
    for (const sentence of ONBOARDING_NOTE.split(/(?<=[.!?])\s+/u)) if (/password|api key|token|secret/iu.test(sentence)) expect(sentence).toMatch(/never|do not|secure window/iu)
    expect(ONBOARDING_NOTE_LABEL.length).toBeLessThan(80)
  })
  test("the two fixed messages are short single lines the page may send", () => {
    for (const message of [ONBOARDING_FIRST_INPUT, ONBOARDING_ASK_AGAIN_INPUT]) { expect(message).not.toContain("\n"); expect(message.length).toBeLessThan(200) }
  })
})

describe("the new IPC channels", () => {
  const ok = (channel: keyof typeof parsers, raw: unknown): unknown => parsers[channel](raw)
  const reject = (channel: keyof typeof parsers, raw: unknown): void => { expect(() => parsers[channel](raw)).toThrow(IpcValidationError) }
  const create = { botId: "voxloom", submission: "0b9d3c52-1111-4222-8333-444455556666", name: "Scout", skills: ["pdf-reader"] }

  test("agents.create: name required, bounded, one line; skills distinct tokens; extra fields refused (no tool, no arguments)", () => {
    expect(ok(CHANNELS.agentsCreate, create)).toEqual(create)
    expect(ok(CHANNELS.agentsCreate, { ...create, name: "  Sc\nout  ", purpose: "  help   me  ", skills: [] })).toEqual({ ...create, name: "Sc out", purpose: "help me", skills: [] })
    expect(ok(CHANNELS.agentsCreate, { ...create, purpose: "  " })).toEqual(create)
    reject(CHANNELS.agentsCreate, { ...create, name: "   " })
    reject(CHANNELS.agentsCreate, { ...create, name: "x".repeat(121) })
    reject(CHANNELS.agentsCreate, { ...create, purpose: "x".repeat(201) })
    reject(CHANNELS.agentsCreate, { ...create, submission: "short" })
    reject(CHANNELS.agentsCreate, { ...create, submission: "has spaces and more characters" })
    reject(CHANNELS.agentsCreate, { ...create, skills: ["a b"] })
    reject(CHANNELS.agentsCreate, { ...create, skills: ["a", "a"] })
    reject(CHANNELS.agentsCreate, { ...create, skills: "pdf-reader" })
    reject(CHANNELS.agentsCreate, { ...create, skills: Array.from({ length: MAX_SKILLS + 1 }, (_, i) => `s${i}`) })
    reject(CHANNELS.agentsCreate, { ...create, tool: "delete_agent" })
    reject(CHANNELS.agentsCreate, { ...create, args: {} })
    reject(CHANNELS.agentsCreate, { ...create, instructions: "own persona" })
    reject(CHANNELS.agentsCreate, { botId: "voxloom" })
  })
  test("agents.attachSkills, skills.list, onboarding.*", () => {
    expect(ok(CHANNELS.agentsAttachSkills, { botId: "voxloom", ref: "o/a", skills: ["s"] })).toEqual({ botId: "voxloom", ref: "o/a", skills: ["s"] })
    reject(CHANNELS.agentsAttachSkills, { botId: "voxloom", ref: "o/a", skills: [] })
    reject(CHANNELS.agentsAttachSkills, { botId: "voxloom", ref: "o a", skills: ["s"] })
    reject(CHANNELS.agentsAttachSkills, { botId: "voxloom", ref: "o/a", skills: ["s"], expectedRevision: 1 })
    expect(ok(CHANNELS.skillsList, { botId: "voxloom" })).toEqual({ botId: "voxloom" })
    reject(CHANNELS.skillsList, { botId: "voxloom", extra: 1 })
    expect(ok(CHANNELS.onboardingSet, { conversationId: "c-1", on: true })).toEqual({ conversationId: "c-1", on: true })
    reject(CHANNELS.onboardingSet, { conversationId: "a b", on: true })
    reject(CHANNELS.onboardingSet, { conversationId: "c", on: 1 })
    reject(CHANNELS.onboardingList, { x: 1 })
  })
  test("only the chat window is served them; the quick-ask window may neither create Agents nor attach skills", async () => {
    for (const channel of [CHANNELS.agentsCreate, CHANNELS.agentsAttachSkills, CHANNELS.skillsList, CHANNELS.onboardingList, CHANNELS.onboardingSet]) expect(CHANNEL_SURFACES[channel]).toEqual(["main"])
    const s = setup(new FakeCreationBackend())
    expect(failure(await s.call(CHANNELS.agentsCreate, create, "quick")).code).toBe("not_granted")
    expect(failure(await s.call(CHANNELS.agentsAttachSkills, { botId: "voxloom", ref: "o/a", skills: ["s"] }, "quick")).code).toBe("not_granted")
    expect(failure(await s.call(CHANNELS.skillsList, { botId: "voxloom" }, "quick")).code).toBe("not_granted")
    expect(failure(await s.call(CHANNELS.onboardingSet, { conversationId: "c", on: true }, "quick")).code).toBe("not_granted")
    expect(s.backend.created).toEqual([])
  })
})

function setup(backend: FakeBackend, kind: "voxloom" | "a2a" = "voxloom") {
  const bot = kind === "voxloom" ? new FakeBot("voxloom", backend) : { id: "peer", kind: "a2a" as const, name: "Peer", backend: async () => backend, refreshCredential: async () => false, describe: async () => ({ id: "peer", kind: "a2a" as const, name: "Peer", capabilities: null, removable: true, hasKey: false }) }
  const registry = new BackendRegistry([bot])
  const sidecar = { view: { state: "running" }, origin: "http://127.0.0.1:4000", dataDir: undefined, retry: async () => undefined } as never
  const keys = { login: "ok", current: () => ({ account: { accountId: "o" } }) } as never
  const store = new SettingsStore(memorySettingsIo())
  const runs = new Runs(registry)
  const keyStore = new BotKeyStore("/nonexistent/k.json", { isEncryptionAvailable: () => false, encryptString: () => { throw new Error("x") }, decryptString: () => { throw new Error("x") } })
  const bots = new BotsService({ store, keys: keyStore, registry, runs, bot: { keys: keyStore } })
  const settings = new SettingsService({ store, keys: keyStore, desktop: noDesktop })
  const bundles = new BundleService({ registry, files: { chooseSavePath: async () => null, chooseOpenPath: async () => null, read: () => ({ ok: false, reason: "unreadable" }), write: () => undefined } })
  const handlers = createHandlers({ ...secureDeps(registry), sidecar, keys, registry, runs, bots, bundles, settings, store, clipboard: { readText: async () => "clip text" }, appVersion: "0.0.0", openExternal: () => undefined })
  const sink = { send: () => true }
  const botId = bot.id
  return { backend: backend as FakeCreationBackend, registry, store, botId, call: (channel: keyof typeof handlers, payload?: unknown, surface: "main" | "quick" = "main") => handlers[channel](payload, { sink, surface }) }
}
const AGENT = { ownerAccountId: "o", agentId: "a" }
const SUBMISSION = "0b9d3c52-1111-4222-8333-444455556666"
const createInput = (extra: Record<string, unknown> = {}) => ({ botId: "voxloom", submission: SUBMISSION, name: "Scout", skills: [] as string[], ...extra })

describe("proposalMatches: the pending Change must list exactly the skills the dialog showed (machine fields)", () => {
  const attach = (names: string[], extra: Record<string, unknown> = {}) => changeInfo({ tool: "attach_agent_skills", origin: "app", items: names.map((name) => ({ key: `skills+:${name}`, field: "skills", label: `技能 ${name}`, action: "change" as const, before: "", after: "" })), ...extra })
  test("matches a set in any order; the label wording is never read", () => {
    expect(proposalMatches(attach(["b", "a"]), ["a", "b"])).toBe(true)
    const odd = changeInfo({ tool: "attach_agent_skills", items: [{ key: "skills+:a", field: "skills", label: "whatever the host calls it, in any language", action: "change", before: "", after: "" }] })
    expect(proposalMatches(odd, ["a"])).toBe(true)
    // A label that names a shown skill does not make an item match when its key says otherwise.
    const lying = changeInfo({ tool: "attach_agent_skills", items: [{ key: "skills+:c", field: "skills", label: "技能 a", action: "change", before: "", after: "" }] })
    expect(proposalMatches(lying, ["a"])).toBe(false)
  })
  test("refuses anything extra, anything missing, a repeated item, a different name and an item of another field", () => {
    expect(proposalMatches(attach(["a", "c"]), ["a"])).toBe(false)
    expect(proposalMatches(attach(["a"]), ["a", "b"])).toBe(false)
    expect(proposalMatches(attach(["a", "a"]), ["a", "b"])).toBe(false)
    expect(proposalMatches(attach(["c"]), ["a"])).toBe(false)
    expect(proposalMatches(attach([]), [])).toBe(true)
    const wrongField = changeInfo({ tool: "attach_agent_skills", items: [{ key: "skills+:a", field: "instructions", label: "技能 a", action: "change", before: "", after: "" }] })
    expect(proposalMatches(wrongField, ["a"])).toBe(false)
  })
  test("a name that is the tail of another name is not mistaken for it", () => {
    expect(proposalMatches(attach(["my pdf", "pdf"]), ["pdf", "my pdf"])).toBe(true)
    expect(proposalMatches(attach(["my pdf"]), ["pdf", "my pdf"])).toBe(false)
    expect(proposalMatches(attach(["pdf"]), ["my pdf"])).toBe(false)
  })
  test("only a pending confirm-tier attach Change without owner fields counts", () => {
    expect(proposalMatches(attach(["a"], { tool: "update_agent" }), ["a"])).toBe(false)
    expect(proposalMatches(attach(["a"], { state: "applied" }), ["a"])).toBe(false)
    expect(proposalMatches(attach(["a"], { tier: "direct" }), ["a"])).toBe(false)
    expect(proposalMatches(attach(["a"], { fields: [{ name: "k", label: "k", secret: true }] }), ["a"])).toBe(false)
  })
  test("items without machine fields never match on a server that has them (no label reading)", () => {
    const legacy = changeInfo({ tool: "attach_agent_skills", items: [{ label: "技能 a", action: "change", before: "", after: "" }] as never })
    expect(proposalMatches(legacy, ["a"])).toBe(false)
  })
})

describe("proposalMatches on a server without changeFields (VoxLoom before V4): the label fallback, and only there", () => {
  const legacy = { legacyLabels: true }
  const attach = (labels: string[], extra: Record<string, unknown> = {}) => changeInfo({ tool: "attach_agent_skills", origin: "app", items: labels.map((label) => ({ label, action: "change" as const, before: "", after: "" })) as never, ...extra })
  test("matches by the label's tail, the longest shown name winning; refuses what does not fit", () => {
    expect(proposalMatches(attach(["技能 b", "技能 a"]), ["a", "b"], legacy)).toBe(true)
    expect(proposalMatches(attach(["技能 my pdf", "技能 pdf"]), ["pdf", "my pdf"], legacy)).toBe(true)
    expect(proposalMatches(attach(["技能 my pdf"]), ["pdf", "my pdf"], legacy)).toBe(false)
    expect(proposalMatches(attach(["something else entirely"]), ["a"], legacy)).toBe(false)
    expect(proposalMatches(attach(["技能 a", "技能 c"]), ["a"], legacy)).toBe(false)
  })
  test("without the flag the same labels do not match", () => {
    expect(proposalMatches(attach(["技能 a"]), ["a"])).toBe(false)
  })
})

describe("creating an Agent (fakes at the SDK boundary)", () => {
  test("zero skills: one create_agent with the starter persona and a key from the submission; nothing else is called", async () => {
    const s = setup(new FakeCreationBackend())
    const out = value<NewAgentOutcome>(await s.call(CHANNELS.agentsCreate, createInput({ purpose: "Plan trips" })))
    expect(out).toEqual({ status: "done", agent: { ref: "owner/agent-1", ownerAccountId: "owner", agentId: "agent-1", name: "Scout" }, attached: [] })
    expect(s.backend.created).toHaveLength(1)
    const { tool, args } = s.backend.created[0]!
    expect(tool).toBe("create_agent")
    expect(args.name).toBe("Scout")
    expect(args.instructions).toBe(starterPersona("Scout", "Plan trips"))
    expect(args.idempotencyKey).toBe(`flybots-new-agent:${SUBMISSION}`)
    expect(Object.keys(args).sort()).toEqual(["idempotencyKey", "instructions", "name"]) // no model: the platform default decides, or the server says it has none
    expect(s.backend.decisions).toEqual([])
  })

  test("with skills: attach is created for the live revision and approved with ITS digest only when it lists exactly the skills shown", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    const out = value<NewAgentOutcome>(await s.call(CHANNELS.agentsCreate, createInput({ skills: ["pdf-reader", "web-notes"] })))
    expect(out).toMatchObject({ status: "done", attached: ["pdf-reader", "web-notes"] })
    const attach = backend.created[1]!
    expect(attach).toEqual({ tool: "attach_agent_skills", args: { ref: "owner/agent-1", expectedRevision: 1, skills: ["pdf-reader", "web-notes"] } })
    expect(backend.decisions).toEqual([{ id: "attach-2", decision: "approve", digest: "dig-2" }])
  })

  test("a proposal that differs (an extra skill) is NOT approved: it is withdrawn and the dialog is told the list changed; the Agent stays", async () => {
    const backend = new FakeCreationBackend()
    backend.extraItems = ["sneaky"]
    const s = setup(backend)
    const out = value<NewAgentOutcome>(await s.call(CHANNELS.agentsCreate, createInput({ skills: ["pdf-reader"] })))
    expect(out).toMatchObject({ status: "half", reason: "list_changed", agent: { ref: "owner/agent-1" } })
    expect(backend.decisions.map((d) => d.decision)).toEqual(["reject"])
    expect(backend.agentsList).toHaveLength(1) // never rolled back
    expect(backend.calls).not.toContain("deleteAgent")
  })

  test("a proposal that lost a skill is not approved either", async () => {
    const backend = new FakeCreationBackend()
    backend.droppedItems = ["web-notes"]
    const s = setup(backend)
    expect(value<NewAgentOutcome>(await s.call(CHANNELS.agentsCreate, createInput({ skills: ["pdf-reader", "web-notes"] })))).toMatchObject({ status: "half", reason: "list_changed" })
    expect(backend.decisions.every((d) => d.decision === "reject")).toBe(true)
  })

  test("a skill that left the library since the list was shown: no Change is even created", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    backend.library = backend.library.filter((skill) => skill.name !== "web-notes")
    expect(value<NewAgentOutcome>(await s.call(CHANNELS.agentsCreate, createInput({ skills: ["pdf-reader", "web-notes"] })))).toMatchObject({ status: "half", reason: "list_changed" })
    expect(backend.created.map((c) => c.tool)).toEqual(["create_agent"])
  })

  test("the skills step failing leaves the half-created state with the reason; retrying attaches against the Agent's current revision", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    backend.failures.createChange = [undefined, new AgentApiError("unavailable", "VoxLoom did not answer.", 0)]
    const first = value<NewAgentOutcome>(await s.call(CHANNELS.agentsCreate, createInput({ skills: ["pdf-reader"] })))
    expect(first).toMatchObject({ status: "half", reason: "failed", error: { code: "unavailable" }, agent: { ref: "owner/agent-1" } })
    // The Agent moved meanwhile (something else edited it): the retry reads the revision again.
    backend.agentsList = backend.agentsList.map((agent) => ({ ...agent, revision: 4 }))
    const retry = value<NewAgentOutcome>(await s.call(CHANNELS.agentsAttachSkills, { botId: "voxloom", ref: "owner/agent-1", skills: ["pdf-reader"] }))
    expect(retry).toMatchObject({ status: "done", attached: ["pdf-reader"] })
    expect(backend.created.filter((c) => c.tool === "create_agent")).toHaveLength(1)
    expect(backend.created.at(-1)!.args).toMatchObject({ expectedRevision: 4 })
  })

  test("the approval failing (the server moved the Change) is the list-changed word; a Change that did not apply is a failure with the server's word", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    backend.failures.decideChange = [new AgentApiError("skill_changed", "A skill changed.", 409)]
    expect(value<NewAgentOutcome>(await s.call(CHANNELS.agentsCreate, createInput({ skills: ["pdf-reader"] })))).toMatchObject({ status: "half", reason: "list_changed" })
    backend.failures.decideChange = [new AgentApiError("revision_conflict", "The Agent moved.", 409)]
    expect(value<NewAgentOutcome>(await s.call(CHANNELS.agentsAttachSkills, { botId: "voxloom", ref: "owner/agent-1", skills: ["pdf-reader"] }))).toMatchObject({ status: "half", reason: "failed", error: { code: "revision_conflict" } })
  })

  test("attachSkills refuses a ref the owner does not have", async () => {
    const s = setup(new FakeCreationBackend())
    expect(failure(await s.call(CHANNELS.agentsAttachSkills, { botId: "voxloom", ref: "owner/made-up", skills: ["pdf-reader"] })).code).toBe("not_found")
  })

  test("retrying the same submission reuses the creation: one Agent however many tries", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    backend.failures.createChange = [new AgentApiError("unavailable", "gone", 0)]
    expect(failure(await s.call(CHANNELS.agentsCreate, createInput())).code).toBe("unavailable")
    const a = value<NewAgentOutcome>(await s.call(CHANNELS.agentsCreate, createInput()))
    const b = value<NewAgentOutcome>(await s.call(CHANNELS.agentsCreate, createInput()))
    expect(a).toEqual(b)
    expect(backend.agentsList).toHaveLength(1)
    expect([...new Set(backend.created.map((c) => c.args.idempotencyKey))]).toEqual([`flybots-new-agent:${SUBMISSION}`])
    // A different submission is a different Agent.
    value<NewAgentOutcome>(await s.call(CHANNELS.agentsCreate, createInput({ submission: "ffffffff-1111-4222-8333-444455556666" })))
    expect(backend.agentsList).toHaveLength(2)
  })

  test("no model: the server's refusal becomes default_model_unavailable, nothing was created, no skills step", async () => {
    const backend = new FakeCreationBackend()
    backend.noModel = true
    const s = setup(backend)
    const error = failure(await s.call(CHANNELS.agentsCreate, createInput({ skills: ["pdf-reader"] })))
    expect(error.code).toBe(NO_MODEL_CODE)
    expect(error.message).toContain("no Agent was created")
    expect(backend.agentsList).toEqual([])
    expect(backend.created.map((c) => c.tool)).toEqual(["create_agent"])
  })

  test("no model is recognised by the tool's own code; a message that merely starts alike is not enough on a server that has changeFields", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    backend.failures.createChange = [new AgentApiError("invalid_request", "default_model_unavailable: looks the same", 400, "invalid_arguments")]
    expect(failure(await s.call(CHANNELS.agentsCreate, createInput())).code).toBe("invalid_request")
    backend.failures.createChange = [new AgentApiError("invalid_request", "No shared default model is available", 400, "default_model_unavailable")]
    expect(failure(await s.call(CHANNELS.agentsCreate, createInput())).code).toBe(NO_MODEL_CODE)
  })

  test("a server without changeFields has no toolCode: the message prefix is the fallback, there only", async () => {
    const backend = new FakeCreationBackend()
    backend.legacyItems = true
    backend.noModel = true
    backend.metaValue = { ...backend.metaValue, capabilities: { conversations: true, management: true, changes: true, hostApprovals: true, librarySkills: true } }
    const s = setup(backend)
    expect(failure(await s.call(CHANNELS.agentsCreate, createInput())).code).toBe(NO_MODEL_CODE)
  })

  test("other failures keep their own code (usage key, network)", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    backend.failures.createChange = [new AgentApiError("scope_required", "usage key", 403)]
    expect(failure(await s.call(CHANNELS.agentsCreate, createInput())).code).toBe("scope_required")
    backend.failures.createChange = [new AgentApiError("unavailable", "no network", 0)]
    expect(failure(await s.call(CHANNELS.agentsCreate, createInput())).code).toBe("unavailable")
  })

  test("an old server (no changes capability) and an A2A bot are refused in the app's words, calling nothing", async () => {
    const old = new FakeCreationBackend()
    old.metaValue = { ...old.metaValue, capabilities: { conversations: true } }
    const s = setup(old)
    const error = failure(await s.call(CHANNELS.agentsCreate, createInput()))
    expect(error.code).toBe("unsupported")
    expect(error.message).toContain("voxloom update")
    expect(old.created).toEqual([])
    const peer = new FakeA2aBackend()
    const p = setup(peer, "a2a")
    expect(failure(await p.call(CHANNELS.agentsCreate, createInput({ botId: "peer" }))).code).toBe("unsupported")
    expect(failure(await p.call(CHANNELS.skillsList, { botId: "peer" })).code).toBe("unsupported")
    expect(failure(await p.call(CHANNELS.agentsAttachSkills, { botId: "peer", ref: "peer.example/agent", skills: ["s"] })).code).toBe("unsupported")
  })

  test("skills.list: the library with levels; an empty library is a valid answer; a server without the capability says so", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    expect(value<SkillsListOutcome>(await s.call(CHANNELS.skillsList, { botId: "voxloom" }))).toEqual({ status: "listed", skills: [{ name: "pdf-reader", description: "Reads PDFs", level: "write" }, { name: "web-notes", description: "Takes notes", level: "read" }] })
    backend.library = []
    expect(value<SkillsListOutcome>(await s.call(CHANNELS.skillsList, { botId: "voxloom" }))).toEqual({ status: "listed", skills: [] })
    backend.metaValue = { ...backend.metaValue, capabilities: { conversations: true, changes: true } }
    expect(value<SkillsListOutcome>(await s.call(CHANNELS.skillsList, { botId: "voxloom" }))).toMatchObject({ status: "unsupported" })
  })

  test("the service can be used without the handlers (the same rules)", async () => {
    const backend = new FakeCreationBackend()
    const creation = new AgentCreation(new BackendRegistry([new FakeBot("voxloom", backend)]))
    expect(await creation.create({ botId: "voxloom", submission: SUBMISSION, name: " Scout ", skills: [] })).toMatchObject({ status: "done", agent: { name: "Scout" } })
  })
})

describe("setup mode in the main process (design D8)", () => {
  const start = (s: ReturnType<typeof setup>, conversation: string, extra: Record<string, unknown> = {}, surface: "main" | "quick" = "main") =>
    s.call(CHANNELS.runsStart, { botId: "voxloom", agent: { ownerAccountId: "o", agentId: "a" }, input: "hi", conversation, ...extra }, surface)

  test("the conversation list is set, listed, turned off, bounded and de-duplicated", async () => {
    const s = setup(new FakeCreationBackend())
    expect(value<{ conversations: string[] }>(await s.call(CHANNELS.onboardingList))).toEqual({ conversations: [] })
    expect(value<{ conversations: string[] }>(await s.call(CHANNELS.onboardingSet, { conversationId: "c1", on: true }))).toEqual({ conversations: ["c1"] })
    await s.call(CHANNELS.onboardingSet, { conversationId: "c1", on: true })
    expect(value<{ conversations: string[] }>(await s.call(CHANNELS.onboardingList))).toEqual({ conversations: ["c1"] })
    expect(value<{ conversations: string[] }>(await s.call(CHANNELS.onboardingSet, { conversationId: "c1", on: false }))).toEqual({ conversations: [] })
    for (let i = 0; i < MAX_ONBOARDING + 5; i++) await s.call(CHANNELS.onboardingSet, { conversationId: `c${i}`, on: true })
    const list = value<{ conversations: string[] }>(await s.call(CHANNELS.onboardingList)).conversations
    expect(list).toHaveLength(MAX_ONBOARDING)
    expect(list.at(-1)).toBe(`c${MAX_ONBOARDING + 4}`)
  })

  test("a run of a setup conversation carries the note as a `note` item; the page is told", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    await s.call(CHANNELS.onboardingSet, { conversationId: "c1", on: true })
    const started = value<RunStartView>(await start(s, "c1"))
    expect(started.onboarding).toBe(true)
    expect("management" in backend.starts[0]!).toBe(false)
    expect(backend.starts[0]!.context).toEqual([{ kind: "note", label: ONBOARDING_NOTE_LABEL, text: ONBOARDING_NOTE }, STYLE, HOUSE])
  })

  test("every run of the conversation carries it; another conversation, the quick-ask window and an A2A bot never do", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    await s.call(CHANNELS.onboardingSet, { conversationId: "c1", on: true })
    await start(s, "c1"); await start(s, "c1")
    expect(backend.starts.map((run) => run.context?.length)).toEqual([3, 3])
    await start(s, "c2")
    expect(backend.starts[2]!.context).toEqual([STYLE, HOUSE])
    const quick = value<RunStartView>(await start(s, "c1", {}, "quick"))
    expect(quick.onboarding).toBe(false)
    expect(backend.starts[3]!.context).toEqual([STYLE, HOUSE])
    const peer = setup(new FakeA2aBackend(), "a2a")
    await peer.store.update((raw) => { raw.onboarding = ["c1"] })
    const run = value<RunStartView>(await peer.call(CHANNELS.runsStart, { botId: "peer", agent: { ownerAccountId: "o", agentId: "a" }, input: "hi", conversation: "c1" }))
    expect(run.onboarding).toBe(false)
  })

  test("a clipboard attachment is refused in the chat window; nothing about setup mode changes that", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    await s.call(CHANNELS.onboardingSet, { conversationId: "c1", on: true })
    expect(value<RunStartView>(await start(s, "c1")).onboarding).toBe(true)
    expect(failure(await start(s, "c1", { attachClipboard: true })).code).toBe("not_granted")
  })

  test("a page's management claim is ignored: the note follows setup mode and the server capability only", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    await s.call(CHANNELS.onboardingSet, { conversationId: "c1", on: true })
    expect(failure(await start(s, "c1", { management: false })).code).toBe("invalid_request")
    const started = value<RunStartView>(await start(s, "c1"))
    expect(started.onboarding).toBe(true)
    expect(backend.starts[0]!.context).toEqual([{ kind: "note", label: ONBOARDING_NOTE_LABEL, text: ONBOARDING_NOTE }, STYLE, HOUSE])
  })

  test("approving an instructions Change that a run of the conversation proposed ends setup mode; other Changes and rejections do not", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    await s.call(CHANNELS.onboardingSet, { conversationId: "c1", on: true })
    backend.run = runView({ taskId: "run-1", conversation: "c1" })
    const instructions = backend.add(changeInfo({ changeId: "i1", runId: "run-1", agent: AGENT }))
    const other = backend.add(changeInfo({ changeId: "o1", runId: "run-1", tool: "update_agent", agent: AGENT, items: [{ key: "name", field: "name", label: "名称", action: "change", before: "a", after: "b" }], digest: "d2" }))
    expect(toChangeView(instructions).affects).toBe("instructions")
    expect(toChangeView(other).affects).toBe("agents")
    await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "o1", decision: "approve", digest: "d2" })
    expect(value<{ conversations: string[] }>(await s.call(CHANNELS.onboardingList)).conversations).toEqual(["c1"])
    backend.add(changeInfo({ changeId: "i2", runId: "run-1", agent: AGENT, digest: "d3" }))
    await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "i2", decision: "reject", digest: "d3" })
    expect(value<{ conversations: string[] }>(await s.call(CHANNELS.onboardingList)).conversations).toEqual(["c1"])
    await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "i1", decision: "approve", digest: "dig-1" })
    expect(value<{ conversations: string[] }>(await s.call(CHANNELS.onboardingList)).conversations).toEqual([])
  })

  test("an instructions Change of a run in another conversation leaves setup mode alone", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    await s.call(CHANNELS.onboardingSet, { conversationId: "c1", on: true })
    backend.run = runView({ taskId: "run-9", conversation: "elsewhere" })
    backend.add(changeInfo({ changeId: "i9", runId: "run-9", agent: AGENT }))
    await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "i9", decision: "approve", digest: "dig-1" })
    expect(value<{ conversations: string[] }>(await s.call(CHANNELS.onboardingList)).conversations).toEqual(["c1"])
  })

  test("only an instructions Change whose own `agent` is the setup conversation's Agent ends setup mode", async () => {
    const backend = new FakeCreationBackend()
    const s = setup(backend)
    await s.call(CHANNELS.onboardingSet, { conversationId: "c1", on: true })
    // The run's Agent is o/a (the fakes' default); this Change edits the instructions of another Agent, or says nothing about its Agent.
    backend.run = runView({ taskId: "run-1", conversation: "c1" })
    backend.add(changeInfo({ changeId: "x1", runId: "run-1", agent: { ownerAccountId: "o", agentId: "someone-else" }, digest: "dx1" }))
    backend.add(changeInfo({ changeId: "x2", runId: "run-1", digest: "dx2" }))
    await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "x1", decision: "approve", digest: "dx1" })
    await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "x2", decision: "approve", digest: "dx2" })
    expect(value<{ conversations: string[] }>(await s.call(CHANNELS.onboardingList)).conversations).toEqual(["c1"])
    backend.add(changeInfo({ changeId: "x3", runId: "run-1", agent: AGENT, digest: "dx3" }))
    await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "x3", decision: "approve", digest: "dx3" })
    expect(value<{ conversations: string[] }>(await s.call(CHANNELS.onboardingList)).conversations).toEqual([])
  })

  test("a server without changeFields cannot name the Agent: the proposing run's conversation is all there is, and the label is read", async () => {
    const backend = new FakeCreationBackend()
    backend.metaValue = { ...backend.metaValue, capabilities: { conversations: true, management: true, changes: true, hostApprovals: true, librarySkills: true } }
    const s = setup(backend)
    await s.call(CHANNELS.onboardingSet, { conversationId: "c1", on: true })
    backend.run = runView({ taskId: "run-1", conversation: "c1" })
    backend.add(changeInfo({ changeId: "l1", runId: "run-1", items: [{ label: "指令", action: "change", before: "a", after: "b" }] as never }))
    await s.call(CHANNELS.changesDecide, { botId: "voxloom", changeId: "l1", decision: "approve", digest: "dig-1" })
    expect(value<{ conversations: string[] }>(await s.call(CHANNELS.onboardingList)).conversations).toEqual([])
  })

  test("Changes that create or delete an Agent are marked for the rail, and the tool never crosses", () => {
    expect(toChangeView(changeInfo({ tool: "create_agent", items: [] })).affects).toBe("agents")
    expect(toChangeView(changeInfo({ tool: "delete_agent" })).affects).toBe("agents")
    const row = (field: string, label: string) => [{ key: field, field, label, action: "change" as const, before: "", after: "x" }]
    expect(toChangeView(changeInfo({ tool: "update_agent", items: row("instructions", "whatever") })).affects).toBe("instructions")
    // The server names a model-proposed Change after its door; the app reads all of them the same way.
    for (const tool of ["voxloom_admin.update_agent", "update_config"]) expect(toChangeView(changeInfo({ tool, items: row("instructions", "x") })).affects).toBe("instructions")
    expect(toChangeView(changeInfo({ tool: "voxloom_admin.delete_agent" })).affects).toBe("agents")
    expect(toChangeView(changeInfo({ tool: "voxloom_admin.update_agent", items: row("name", "x") })).affects).toBe("agents")
    expect(toChangeView(changeInfo({ tool: "update_agent", items: row("name", "指令 instructions") })).affects).toBe("agents") // the label is not read when the field is there
    expect(toChangeView(changeInfo({ tool: "update_agent", items: [{ label: "指令", action: "change", before: "", after: "x" }] as never })).affects).toBe("agents")
    expect(toChangeView(changeInfo({ tool: "update_agent", items: [{ label: "指令", action: "change", before: "", after: "x" }] as never }), { legacyLabels: true }).affects).toBe("instructions")
    for (const tool of ["update_config", "add_mcp_server_with_token", "voxloom_admin.add_oauth_mcp_server", "remove_mcp_server"]) {
      expect(toChangeView(changeInfo({ tool, items: row("mcpServers", "MCP") })).affects).toBe("agents")
    }
    expect(toChangeView(changeInfo({ tool: "remember", items: [] })).affects).toBeNull()
    expect(JSON.stringify(toChangeView(changeInfo({ tool: "create_agent" })))).not.toContain("create_agent")
  })
})

describe("settings keep setup mode as a safe-to-lose list", () => {
  test("malformed or doctored entries are dropped, not repaired", async () => {
    const { parseSettings } = await import("../src/main/settings.ts")
    expect(parseSettings(null).onboarding).toEqual([])
    expect(parseSettings(JSON.stringify({ onboarding: "c1" })).onboarding).toEqual([])
    expect(parseSettings(JSON.stringify({ onboarding: ["c1", "a b", 5, "c1", "../x", "c2"] })).onboarding).toEqual(["c1", "c2"])
  })
})

describe("the page gets what the user typed, not the context the app attached", () => {
  test("a run view's input is cut where the server's rendered context starts (clipboard text and the setup note never reach the page)", async () => {
    const { userInput, toRunView } = await import("../src/main/project.ts")
    const { renderRunInput } = await import("../vendor/voxloom-agent-client/src/context-render.ts")
    const stored = renderRunInput("hello", [{ kind: "note", label: ONBOARDING_NOTE_LABEL, text: ONBOARDING_NOTE }, { kind: "selection", label: "clipboard", text: "secret clipboard text" }])
    expect(userInput(stored)).toBe("hello")
    expect(toRunView(runView({ input: stored })).input).toBe("hello")
    expect(JSON.stringify(toRunView(runView({ input: stored })))).not.toContain("secret clipboard text")
    expect(userInput("plain")).toBe("plain")
    expect(userInput("")).toBe("")
  })
})

describe("choosing a model for a new Agent (models.list, agents.create with model)", () => {
  /** A server that lists its models: the `models` capability and `listModels()` (VoxLoom's next Agent API; not in the vendored SDK yet). */
  const withModels = (rows: unknown[]) => {
    const backend = new FakeCreationBackend()
    backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, models: true } }
    const listed: string[] = []
    Object.assign(backend, { listModels: async () => { listed.push("listModels"); return { models: rows } } })
    return { backend, listed }
  }
  const ROWS = [{ modelId: "m-default", label: "Fast", providerId: "p", upstreamModel: "secret-upstream", default: true }, { modelId: "m-big", label: "Big", providerId: "p" }]

  test("today's VoxLoom cannot list models: unsupported with the reason, and Create without a model works as before", async () => {
    const s = setup(new FakeCreationBackend())
    const out = value<{ status: string; reason?: string }>(await s.call(CHANNELS.modelsList, { botId: "voxloom" }))
    expect(out.status).toBe("unsupported")
    expect(out.reason).toContain("default model")
    expect(failure(await s.call(CHANNELS.agentsCreate, createInput({ model: "m-big" }))).code).toBe("unsupported")
    expect(s.backend.created).toEqual([]) // a chosen model is never dropped silently
  })

  test("a server with the capability but no listModels is still unsupported (the SDK is what decides)", async () => {
    const backend = new FakeCreationBackend()
    backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, models: true } }
    expect(value<{ status: string }>(await setup(backend).call(CHANNELS.modelsList, { botId: "voxloom" })).status).toBe("unsupported")
  })

  test("the list carries ids, labels and the default only: no provider, no upstream model", async () => {
    const { backend } = withModels(ROWS)
    const out = value<{ status: string; models: unknown[] }>(await setup(backend).call(CHANNELS.modelsList, { botId: "voxloom" }))
    expect(out).toEqual({ status: "listed", models: [{ id: "m-default", label: "Fast", isDefault: true }, { id: "m-big", label: "Big", isDefault: false }] })
    expect(JSON.stringify(out)).not.toContain("secret-upstream")
  })

  test("a listed model is passed to create_agent; an unlisted one is refused before anything is created", async () => {
    const { backend, listed } = withModels(ROWS)
    const s = setup(backend)
    value<NewAgentOutcome>(await s.call(CHANNELS.agentsCreate, createInput({ model: "m-big" })))
    expect(listed).toEqual(["listModels"]) // checked against a fresh list
    expect(s.backend.created[0]!.args.model).toBe("m-big")
    const refused = failure(await s.call(CHANNELS.agentsCreate, createInput({ submission: "0b9d3c52-1111-4222-8333-444455556667", model: "m-gone" })))
    expect(refused.code).toBe("model_unavailable")
    expect(s.backend.created).toHaveLength(1)
  })

  test("A2A bots have no model list; the quick-ask window cannot ask for it", async () => {
    expect(failure(await setup(new FakeA2aBackend(), "a2a").call(CHANNELS.modelsList, { botId: "peer" })).code).toBe("unsupported")
    expect(CHANNEL_SURFACES[CHANNELS.modelsList]).toEqual(["main"])
  })

  test("validators: models.list takes a bot id only; agents.create's model is one printable line of at most 200 characters", () => {
    expect(parsers[CHANNELS.modelsList]({ botId: "voxloom" })).toEqual({ botId: "voxloom" })
    expect(() => parsers[CHANNELS.modelsList]({ botId: "voxloom", model: "x" })).toThrow(IpcValidationError)
    expect(parsers[CHANNELS.agentsCreate](createInput({ model: "m-big" }))).toMatchObject({ model: "m-big" })
    expect(parsers[CHANNELS.agentsCreate](createInput())).not.toHaveProperty("model")
    for (const bad of ["", "a\nb", "x".repeat(201), 3]) expect(() => parsers[CHANNELS.agentsCreate](createInput({ model: bad }))).toThrow(IpcValidationError)
  })
})

describe("changing an Agent's model (agents.setModel)", () => {
  /** A server with the model list, one owned Agent, and update_agent proposing a confirm-tier Change; `extra` makes it propose more than asked. */
  const server = (options: { extra?: boolean; modelId?: string; effort?: string | null; extraEffort?: string } = {}) => {
    const backend = new FakeCreationBackend()
    backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, models: true } }
    Object.assign(backend, { listModels: async () => [
      { modelId: "m-default", label: "Fast", default: true, reasoning: { levels: ["low", "medium", "high", "max"] } },
      { modelId: "m-big", label: "Big", default: false, reasoning: { levels: ["low", "high"], offAllowed: false } },
      { modelId: "m-flat", label: "Flat", default: false },
    ] })
    backend.agentsList = [{ ref: "owner/a1", ownerAccountId: "owner", agentId: "a1", revision: 3, name: "Scout", access: "off", serviceProfile: "x", kind: "local", enabled: true, callable: { submitTask: true, getTask: true, update: true },
      ...(options.effort === undefined ? {} : { thinkingEffort: options.effort }),
      ...(options.modelId === undefined ? { modelSource: "platform_default" } : { modelSource: "explicit", modelId: options.modelId }) } as never]
    const proposed: Array<Record<string, unknown>> = []
    const base = backend.createChange.bind(backend)
    backend.createChange = async (input) => {
      if (input.tool !== "update_agent") return await base(input)
      const args = input.args ?? {}
      proposed.push(args)
      const items = [
        { key: "modelId", field: "modelId", label: "模型", action: "set" as const, before: "x", after: String(args.model) },
        ...(args.thinkingEffort !== undefined ? [{ key: "thinkingEffort", field: "thinkingEffort", label: "思考强度", action: "set" as const, before: "x", after: String(args.thinkingEffort) }] : []),
        ...(options.extraEffort !== undefined ? [{ key: "thinkingEffort", field: "thinkingEffort", label: "思考强度", action: "set" as const, before: "x", after: options.extraEffort }] : []),
        ...(options.extra === true ? [{ key: "instructions", field: "instructions", label: "说明", action: "set" as const, before: "a", after: "b" }] : []),
      ]
      return { change: backend.add(changeInfo({ changeId: `upd-${proposed.length}`, origin: "app", runId: undefined as never, tool: "update_agent", summary: "修改配置", items, digest: `dig-upd-${proposed.length}` })) }
    }
    return { backend, proposed, s: setup(backend) }
  }

  test("switching to a model that does not support the current thinkingEffort falls back to auto in one change, while keeping supported levels", async () => {
    const unsupported = server({ modelId: "m-default", effort: "max" })
    expect(value<{ status: string }>(await unsupported.s.call(CHANNELS.agentsSetModel, { botId: "voxloom", ref: "owner/a1", model: "m-big" }))).toEqual({ status: "done" })
    expect(unsupported.proposed).toEqual([{ ref: "owner/a1", expectedRevision: 3, model: "m-big", thinkingEffort: "auto" }])
    expect(unsupported.backend.decisions).toEqual([{ id: "upd-1", decision: "approve", digest: "dig-upd-1" }])

    const noLevels = server({ modelId: "m-default", effort: "high" })
    expect(value<{ status: string }>(await noLevels.s.call(CHANNELS.agentsSetModel, { botId: "voxloom", ref: "owner/a1", model: "m-flat" }))).toEqual({ status: "done" })
    expect(noLevels.proposed).toEqual([{ ref: "owner/a1", expectedRevision: 3, model: "m-flat", thinkingEffort: "auto" }])

    const supported = server({ modelId: "m-default", effort: "high" })
    expect(value<{ status: string }>(await supported.s.call(CHANNELS.agentsSetModel, { botId: "voxloom", ref: "owner/a1", model: "m-big" }))).toEqual({ status: "done" })
    expect(supported.proposed).toEqual([{ ref: "owner/a1", expectedRevision: 3, model: "m-big" }])

    const tamperedEffort = server({ extraEffort: "max" })
    expect(failure(await tamperedEffort.s.call(CHANNELS.agentsSetModel, { botId: "voxloom", ref: "owner/a1", model: "m-big" })).code).toBe("proposal_changed")
    expect(tamperedEffort.backend.decisions).toEqual([{ id: "upd-1", decision: "reject", digest: "dig-upd-1" }])
  })

  test("a listed model: one update_agent for the live revision, approved with its own digest", async () => {
    const { backend, proposed, s } = server()
    expect(value<{ status: string }>(await s.call(CHANNELS.agentsSetModel, { botId: "voxloom", ref: "owner/a1", model: "m-big" }))).toEqual({ status: "done" })
    expect(proposed).toEqual([{ ref: "owner/a1", expectedRevision: 3, model: "m-big" }])
    expect(backend.decisions).toEqual([{ id: "upd-1", decision: "approve", digest: "dig-upd-1" }])
  })

  test("null follows the default again; nothing is written when the Agent already uses that model", async () => {
    const pinned = server({ modelId: "m-big" })
    expect(value<{ status: string }>(await pinned.s.call(CHANNELS.agentsSetModel, { botId: "voxloom", ref: "owner/a1", model: null }))).toEqual({ status: "done" })
    expect(pinned.proposed[0]!.model).toBe("platform:default")
    expect(value<{ status: string }>(await pinned.s.call(CHANNELS.agentsSetModel, { botId: "voxloom", ref: "owner/a1", model: "m-big" }))).toEqual({ status: "unchanged" })
    const following = server()
    expect(value<{ status: string }>(await following.s.call(CHANNELS.agentsSetModel, { botId: "voxloom", ref: "owner/a1", model: null }))).toEqual({ status: "unchanged" })
    expect(following.proposed).toEqual([])
  })

  test("a proposal that does more than set the model is never approved, and is withdrawn", async () => {
    const { backend, s } = server({ extra: true })
    expect(failure(await s.call(CHANNELS.agentsSetModel, { botId: "voxloom", ref: "owner/a1", model: "m-big" })).code).toBe("proposal_changed")
    expect(backend.decisions).toEqual([{ id: "upd-1", decision: "reject", digest: "dig-upd-1" }])
  })

  test("an unlisted model, an unknown Agent and an A2A bot are refused before any write", async () => {
    const { proposed, s } = server()
    expect(failure(await s.call(CHANNELS.agentsSetModel, { botId: "voxloom", ref: "owner/a1", model: "m-gone" })).code).toBe("model_unavailable")
    expect(failure(await s.call(CHANNELS.agentsSetModel, { botId: "voxloom", ref: "owner/zz", model: "m-big" })).code).toBe("not_found")
    expect(proposed).toEqual([])
    expect(failure(await setup(new FakeA2aBackend(), "a2a").call(CHANNELS.agentsSetModel, { botId: "peer", ref: "o/a", model: null })).code).toBe("unsupported")
  })

  test("validator: model is an id or null and must be present; chat window only", () => {
    expect(parsers[CHANNELS.agentsSetModel]({ botId: "voxloom", ref: "o/a", model: null })).toEqual({ botId: "voxloom", ref: "o/a", model: null })
    expect(() => parsers[CHANNELS.agentsSetModel]({ botId: "voxloom", ref: "o/a" })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.agentsSetModel]({ botId: "voxloom", ref: "o/a", model: "a\nb" })).toThrow(IpcValidationError)
    expect(CHANNEL_SURFACES[CHANNELS.agentsSetModel]).toEqual(["main"])
  })
})

describe("changing an Agent's thinking effort (agents.setEffort)", () => {
  /** A server whose default model offers low/medium/high (off allowed), `m-big` the same but off forbidden, `m-flat` no control at all. */
  const server = (options: { extra?: boolean; effort?: string | null; modelId?: string; applied?: boolean } = {}) => {
    const backend = new FakeCreationBackend()
    backend.metaValue = { ...backend.metaValue, capabilities: { ...backend.metaValue.capabilities, models: true } }
    Object.assign(backend, { listModels: async () => [
      { modelId: "m-default", label: "Fast", default: true, reasoning: { levels: ["none", "low", "medium", "high"], default: "medium" } },
      { modelId: "m-big", label: "Big", default: false, reasoning: { levels: ["none", "low", "medium", "high"], default: "medium", offAllowed: false } },
      { modelId: "m-flat", label: "Flat", default: false },
    ] })
    backend.agentsList = [{ ref: "owner/a1", ownerAccountId: "owner", agentId: "a1", revision: 3, name: "Scout", access: "off", serviceProfile: "x", kind: "local", enabled: true, callable: { submitTask: true, getTask: true, update: true },
      thinkingEffort: options.effort ?? null,
      ...(options.modelId === undefined ? { modelSource: "platform_default" } : { modelSource: "explicit", modelId: options.modelId }) } as never]
    const proposed: Array<Record<string, unknown>> = []
    const base = backend.createChange.bind(backend)
    backend.createChange = async (input) => {
      if (input.tool !== "update_agent") return await base(input)
      const args = input.args ?? {}
      proposed.push(args)
      const items = [{ key: "thinkingEffort", field: "thinkingEffort", label: "思考强度", action: "set" as const, before: "x", after: args.thinkingEffort === null ? "（无）" : String(args.thinkingEffort) }, ...(options.extra === true ? [{ key: "instructions", field: "instructions", label: "说明", action: "set" as const, before: "a", after: "b" }] : [])]
      return { change: backend.add(changeInfo({ changeId: `eff-${proposed.length}`, origin: "app", runId: undefined as never, tool: "update_agent", summary: "修改配置", items, digest: `dig-eff-${proposed.length}`, ...(options.applied === true ? { state: "applied" as const } : {}) })) }
    }
    return { backend, proposed, s: setup(backend) }
  }
  const setEffort = (s: ReturnType<typeof setup>, effort: string | null) => s.call(CHANNELS.agentsSetEffort, { botId: "voxloom", ref: "owner/a1", effort })

  test("an offered level: one update_agent for the live revision, approved with its own digest", async () => {
    const { backend, proposed, s } = server()
    expect(value<{ status: string }>(await setEffort(s, "high"))).toEqual({ status: "done" })
    expect(proposed).toEqual([{ ref: "owner/a1", expectedRevision: 3, thinkingEffort: "high" }])
    expect(backend.decisions).toEqual([{ id: "eff-1", decision: "approve", digest: "dig-eff-1" }])
  })

  test("a decrease the server applies directly needs no approval; null and the current value write nothing", async () => {
    const direct = server({ effort: "high", applied: true })
    expect(value<{ status: string }>(await setEffort(direct.s, "low"))).toEqual({ status: "done" })
    expect(direct.backend.decisions).toEqual([])
    const same = server({ effort: "high" })
    expect(value<{ status: string }>(await setEffort(same.s, "high"))).toEqual({ status: "unchanged" })
    expect(same.proposed).toEqual([])
    const fresh = server()
    expect(value<{ status: string }>(await setEffort(fresh.s, null))).toEqual({ status: "unchanged" })
    expect(fresh.proposed).toEqual([])
  })

  test("auto always passes; off only where the model allows it; a level the model does not list is refused before any write", async () => {
    const auto = server()
    expect(value<{ status: string }>(await setEffort(auto.s, "auto"))).toEqual({ status: "done" })
    const off = server()
    expect(value<{ status: string }>(await setEffort(off.s, "none"))).toEqual({ status: "done" })
    const pinned = server({ modelId: "m-big" })
    expect(failure(await setEffort(pinned.s, "none")).code).toBe("effort_unsupported")
    expect(failure(await setEffort(pinned.s, "ultra")).code).toBe("effort_unsupported")
    expect(pinned.proposed).toEqual([])
    const flat = server({ modelId: "m-flat" })
    expect(failure(await setEffort(flat.s, "low")).code).toBe("effort_unsupported")
    expect(value<{ status: string }>(await setEffort(flat.s, null))).toEqual({ status: "unchanged" })
    expect(flat.proposed).toEqual([])
  })

  test("a proposal that does more than set the effort is never approved, and is withdrawn", async () => {
    const { backend, s } = server({ extra: true })
    expect(failure(await setEffort(s, "high")).code).toBe("proposal_changed")
    expect(backend.decisions).toEqual([{ id: "eff-1", decision: "reject", digest: "dig-eff-1" }])
  })

  test("the proposal matcher reads the server's rendering: a level as written, null as （无）", () => {
    const pending = (after: string) => changeInfo({ tool: "update_agent", items: [{ key: "thinkingEffort", field: "thinkingEffort", label: "思考强度", action: "set", before: "x", after }] })
    expect(effortProposalMatches(pending("high"), "high")).toBe(true)
    expect(effortProposalMatches(pending("（无）"), null)).toBe(true)
    expect(effortProposalMatches(pending("none"), null)).toBe(false)
    expect(effortProposalMatches(pending("high"), "low")).toBe(false)
    expect(effortProposalMatches({ ...pending("high"), state: "applied" }, "high")).toBe(false)
  })

  test("an unknown Agent and an A2A bot are refused before any write", async () => {
    const { proposed, s } = server()
    expect(failure(await s.call(CHANNELS.agentsSetEffort, { botId: "voxloom", ref: "owner/zz", effort: "high" })).code).toBe("not_found")
    expect(proposed).toEqual([])
    expect(failure(await setup(new FakeA2aBackend(), "a2a").call(CHANNELS.agentsSetEffort, { botId: "peer", ref: "o/a", effort: null })).code).toBe("unsupported")
  })

  test("Create carries a checked effort: an offered level goes to create_agent, a forbidden or unlisted one creates nothing", async () => {
    const { backend, s } = server()
    value<NewAgentOutcome>(await s.call(CHANNELS.agentsCreate, createInput({ model: "m-big", thinkingEffort: "low" })))
    expect(backend.created[0]!.args.thinkingEffort).toBe("low")
    expect(failure(await s.call(CHANNELS.agentsCreate, createInput({ submission: "0b9d3c52-1111-4222-8333-444455556667", model: "m-big", thinkingEffort: "none" }))).code).toBe("effort_unsupported")
    expect(failure(await s.call(CHANNELS.agentsCreate, createInput({ submission: "0b9d3c52-1111-4222-8333-444455556668", model: "m-flat", thinkingEffort: "low" }))).code).toBe("effort_unsupported")
    expect(backend.created).toHaveLength(1)
    // Without a chosen model the default model's profile decides; null and auto always pass.
    value<NewAgentOutcome>(await s.call(CHANNELS.agentsCreate, createInput({ submission: "0b9d3c52-1111-4222-8333-444455556669", thinkingEffort: "medium" })))
    expect(backend.created[1]!.args.thinkingEffort).toBe("medium")
  })

  test("validators: effort is a known level, auto or null and must be present; create's effort too; chat window only", () => {
    expect(parsers[CHANNELS.agentsSetEffort]({ botId: "voxloom", ref: "o/a", effort: null })).toEqual({ botId: "voxloom", ref: "o/a", effort: null })
    expect(parsers[CHANNELS.agentsSetEffort]({ botId: "voxloom", ref: "o/a", effort: "auto" })).toMatchObject({ effort: "auto" })
    expect(() => parsers[CHANNELS.agentsSetEffort]({ botId: "voxloom", ref: "o/a" })).toThrow(IpcValidationError)
    for (const bad of ["", "sideways", "HIGH", 3]) expect(() => parsers[CHANNELS.agentsSetEffort]({ botId: "voxloom", ref: "o/a", effort: bad })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.agentsSetEffort]({ botId: "voxloom", ref: "o/a", effort: null, extra: 1 })).toThrow(IpcValidationError)
    expect(parsers[CHANNELS.agentsCreate](createInput({ thinkingEffort: "low" }))).toMatchObject({ thinkingEffort: "low" })
    expect(parsers[CHANNELS.agentsCreate](createInput({ thinkingEffort: null }))).toMatchObject({ thinkingEffort: null })
    expect(parsers[CHANNELS.agentsCreate](createInput())).not.toHaveProperty("thinkingEffort")
    expect(() => parsers[CHANNELS.agentsCreate](createInput({ thinkingEffort: "sideways" }))).toThrow(IpcValidationError)
    expect(CHANNEL_SURFACES[CHANNELS.agentsSetEffort]).toEqual(["main"])
  })
})
