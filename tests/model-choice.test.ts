// The page's side of choosing a model: the catalog projection, the New Agent dialog's model state, and the first-run welcome.
import { describe, expect, test } from "bun:test"
import { resolveProviderAndModel, toModelChoices, MODEL_LIST_MAX } from "../src/main/model-catalog.ts"
import type { AgentView, AppStatus, BotView, ModelChoiceView, ModelReasoningView } from "../src/shared/model.ts"
import { toAgentView } from "../src/main/project.ts"
import { FOLLOW_DEFAULT_VALUE, modelChangeText, modelOptions, modelValue, showsModel } from "../src/renderer/state/agent-model.ts"
import { effectiveReasoning, effortChangeText, effortOptions, effortSupported, effortValue, showsEffort } from "../src/renderer/state/agent-effort.ts"
import { canCreate, chosenEffort, chosenModel, dialogReasoning, lacksModel, modelLabel, newAgentReducer, problemOf, type NewAgentDialog, type NewAgentState } from "../src/renderer/state/new-agent.ts"
import { showWelcome, welcome, WELCOME_TITLE } from "../src/renderer/state/welcome.ts"

describe("toModelChoices", () => {
  test("ids exactly as written, labels cleaned, the first default only, duplicates and odd rows dropped", () => {
    expect(toModelChoices({ models: [
      { modelId: "a", label: "  Alpha\nmodel ", default: true }, { modelId: "b", default: true }, { id: "c", label: "" }, { modelId: "a" },
      { modelId: "bad\nid" }, { modelId: "x".repeat(201) }, { label: "no id" }, null, "text",
    ] })).toEqual([{ id: "a", label: "Alpha model", isDefault: true }, { id: "b", label: "b", isDefault: false }, { id: "c", label: "c", isDefault: false }])
    expect(toModelChoices([{ modelId: "z" }])).toEqual([{ id: "z", label: "z", isDefault: false }])
    expect(toModelChoices(null)).toEqual([])
    expect(toModelChoices({ models: Array.from({ length: MODEL_LIST_MAX + 5 }, (_, i) => ({ modelId: `m${i}` })) })).toHaveLength(MODEL_LIST_MAX)
  })
})

const run = (actions: Array<Parameters<typeof newAgentReducer>[1]>, from: NewAgentState = null): NewAgentDialog => actions.reduce(newAgentReducer, from) as NewAgentDialog
const open = { type: "open" as const, botId: "voxloom", submission: "sub-1", dataDir: null, skills: false, canAddModel: true }
const named = { type: "name" as const, value: "Scout", submission: "sub-2" }
const listed = (models: Array<{ id: string; label: string; isDefault: boolean; reasoning?: ModelReasoningView }>) => ({ type: "models_loaded" as const, outcome: { status: "listed" as const, models } })
const TWO = [{ id: "m1", label: "Fast", isDefault: true }, { id: "m2", label: "Big", isDefault: false }]

describe("the New Agent dialog's model", () => {
  test("Create waits for the list; the default is picked and not sent; another choice is sent and is a new submission", () => {
    expect(canCreate(run([open, named]))).toBe(false)
    const ready = run([open, named, listed(TWO)])
    expect(ready.models).toEqual({ status: "ready", choices: TWO, selected: "m1" })
    expect(canCreate(ready)).toBe(true)
    expect(chosenModel(ready.models)).toBeUndefined()
    const picked = run([{ type: "model", id: "m2", submission: "sub-3" }], ready)
    expect(chosenModel(picked.models)).toBe("m2")
    expect(picked.submission).toBe("sub-3")
    expect(run([{ type: "model", id: "made-up", submission: "sub-4" }], ready)).toBe(ready)
    expect(modelLabel(TWO[0]!)).toBe("Fast (default)")
  })

  test("no default marked: the first is picked and sent", () => {
    const ready = run([open, named, listed([{ id: "a", label: "A", isDefault: false }])])
    expect(chosenModel(ready.models)).toBe("a")
  })

  test("no model at all: Create is off until one is added; the reload picks it and clears the no-model failure", () => {
    const none = run([open, named, listed([])])
    expect(lacksModel(none.models)).toBe(true)
    expect(canCreate(none)).toBe(false)
    const failed = { ...none, problem: problemOf({ code: "default_model_unavailable", message: "VoxLoom has no model yet." }, "create", null, true) }
    const after = run([{ type: "model_added", message: "added" }, listed(TWO)], failed)
    expect(after.problem).toBeNull()
    expect(canCreate(after)).toBe(true)
  })

  test("a reload keeps the user's choice while it is listed", () => {
    const picked = run([open, named, listed(TWO), { type: "model", id: "m2", submission: "s" }, listed(TWO)])
    expect(picked.models).toMatchObject({ selected: "m2" })
    expect(run([listed([TWO[0]!])], picked).models).toMatchObject({ selected: "m1" })
  })

  test("an older server or a failed list: the reason is shown and Create uses the default model", () => {
    const old = run([open, named, { type: "models_loaded", outcome: { status: "unsupported", reason: "needs newer" } }])
    expect(old.models).toEqual({ status: "unavailable", reason: "needs newer" })
    expect(canCreate(old)).toBe(true)
    expect(chosenModel(old.models)).toBeUndefined()
    const failed = run([open, named, { type: "models_failed", error: { code: "unavailable", message: "down." } }])
    expect(failed.models).toMatchObject({ status: "failed" })
    expect((failed.models as { text: string }).text).toContain("default model")
    expect(canCreate(failed)).toBe(true)
  })

  test("a model that went away is said plainly", () => {
    expect(problemOf({ code: "model_unavailable", message: "That model is no longer available." }, "create", null).text).toBe("That model is no longer available.")
  })
})

describe("the first-run welcome", () => {
  const bot: BotView = { id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: { conversations: true, approvals: true, streaming: true, taskGrouping: true, bundles: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: true, models: true }, removable: false, hasKey: false }
  const status = (over: Partial<AppStatus["sidecar"]> = {}, rest: Partial<AppStatus> = {}): AppStatus => ({
    sidecar: { state: "running", bundled: { version: "1.0.0" }, ready: { executor: "connected", model: "missing", agent: "Assistant" }, ...over },
    login: "ok", dataDir: null, shortcut: { state: "active", accelerator: "Alt+Space" } as never, versions: { app: "1", sdk: "1", apiMajor: 1, apiRevision: 4 }, ...rest,
  })

  test("bundled model setup stays in the app, while a system engine can use its terminal command", () => {
    const shown = welcome(status(), bot, { canAddModel: true })!
    expect(shown.title).toBe(WELCOME_TITLE)
    expect(shown.text).toContain("came with Flybots")
    expect(shown.text).toContain("secure window")
    expect(shown).toMatchObject({ addModel: true, discoverModels: true })
    expect(shown.command).toBeNull()
    const unavailable = welcome(status(), bot, { canAddModel: false })!
    expect(unavailable.text).not.toContain("terminal")
    expect(unavailable.command).toBeNull()
    const { bundled: _bundled, ...unbundled } = status().sidecar
    expect(welcome({ ...status(), sidecar: unbundled }, bot, { canAddModel: true })?.discoverModels).toBe(false)
    expect(welcome({ ...status(), sidecar: unbundled }, bot, { canAddModel: true })?.command).toContain("provisions add-provider")
    expect(welcome({ ...status(), sidecar: unbundled }, bot, { canAddModel: false })!.text).toContain("restart Flybots")
  })

  test("not shown once there is a model, when models are already configured, before VoxLoom runs, when signed out, or for an A2A bot", () => {
    expect(welcome(status({ ready: { executor: "connected", model: "ready", agent: "A" } }), bot, { canAddModel: true })).toBeNull()
    expect(welcome(status(), bot, { canAddModel: true, hasConfiguredModels: true })).toBeNull()
    expect(welcome(status({ state: "starting" }), bot, { canAddModel: true })).toBeNull()
    expect(welcome(status({}, { login: "not_logged_in" }), bot, { canAddModel: true })).toBeNull()
    expect(welcome(status(), { ...bot, kind: "a2a" }, { canAddModel: true })).toBeNull()
    expect(welcome(null, bot, { canAddModel: true })).toBeNull()
    // Before the app knows what the server can do, it says nothing rather than the wrong way to add a model.
    expect(welcome(status(), { ...bot, capabilities: null }, { canAddModel: false })).toBeNull()
  })

  test("showWelcome never hijacks a newly created Agent with a pinned model, a remote A2A Agent, or while models are still loading", () => {
    const card = welcome(status(), bot, { canAddModel: true })!
    const baseAgent: AgentView = { ref: "o/cfo", ownerAccountId: "o", agentId: "cfo", name: "CFO", enabled: true, owned: true, callable: true, model: { kind: "default" } }
    // Genuine fresh install (no models configured, default-following Agent with 0 turns): shows WelcomeCard.
    expect(showWelcome(card, { conversationId: "thread:cfo", earlier: false, turnsCount: 0, agent: baseAgent, modelsLoading: false })).toBe(true)
    // While models are loading on startup: do not flash WelcomeCard or trigger local scans.
    expect(showWelcome(card, { conversationId: "thread:cfo", earlier: false, turnsCount: 0, agent: baseAgent, modelsLoading: true })).toBe(false)
    // Newly created Agent with an explicit pinned model (0 turns): never replaced by WelcomeCard.
    expect(showWelcome(card, { conversationId: "thread:cfo", earlier: false, turnsCount: 0, agent: { ...baseAgent, model: { kind: "pinned", id: "bailian.deepseek-v4.1-flash-1017" } }, modelsLoading: false })).toBe(false)
    // Remote A2A Agent (0 turns): uses provider's LLM, never local model setup.
    expect(showWelcome(card, { conversationId: "thread:a2a", earlier: false, turnsCount: 0, agent: { ...baseAgent, kind: "a2a" }, modelsLoading: false })).toBe(false)
    // Existing conversation with turns: never replaced.
    expect(showWelcome(card, { conversationId: "thread:cfo", earlier: false, turnsCount: 2, agent: baseAgent, modelsLoading: false })).toBe(false)
    // Once models are configured, card is null.
    expect(showWelcome(null, { conversationId: null, earlier: false, turnsCount: 0, agent: null, modelsLoading: false })).toBe(false)
  })
})

describe("resolveProviderAndModel", () => {
  test("resolves real VoxLoom dot-separated IDs, dotted provider IDs, and sanitized upstream names via providers", () => {
    const providers = [
      { providerId: "bailian", sharedModels: ["deepseek-v4.1-flash-1017", "qwen3.8-flash"] },
      { providerId: "my.corp", sharedModels: ["gpt-4.1"] },
      { providerId: "openrouter", sharedModels: ["anthropic/claude-3.5-sonnet"] },
    ]
    expect(resolveProviderAndModel("bailian.deepseek-v4.1-flash-1017", providers)).toEqual({ providerId: "bailian", model: "deepseek-v4.1-flash-1017" })
    expect(resolveProviderAndModel("my.corp.gpt-4.1", providers)).toEqual({ providerId: "my.corp", model: "gpt-4.1" })
    expect(resolveProviderAndModel("openrouter.anthropic-claude-3.5-sonnet", providers)).toEqual({ providerId: "openrouter", model: "anthropic/claude-3.5-sonnet" })
  })

  test("falls back cleanly to slash or dot splitting without providers and rejects unsplittable ids", () => {
    expect(resolveProviderAndModel("openai/gpt-4o")).toEqual({ providerId: "openai", model: "gpt-4o" })
    expect(resolveProviderAndModel("bailian.deepseek-v4.1-flash-1017")).toEqual({ providerId: "bailian", model: "deepseek-v4.1-flash-1017" })
    expect(resolveProviderAndModel("plain")).toBeNull()
    expect(resolveProviderAndModel(".leading")).toBeNull()
    expect(resolveProviderAndModel("trailing.")).toBeNull()
  })
})

describe("the Agent's model in the conversation header", () => {
  const voxloom = (models: boolean): BotView => ({ id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: { conversations: true, approvals: true, streaming: true, taskGrouping: true, bundles: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: false, models }, removable: false, hasKey: false })
  const agent = (over: Partial<AgentView> = {}): AgentView => ({ ref: "o/a", ownerAccountId: "o", agentId: "a", name: "Scout", enabled: true, owned: true, callable: true, model: { kind: "default" }, ...over })

  test("shown only for the owner's own local Agent, on a server that lists models, when the server said which model it uses", () => {
    expect(showsModel(voxloom(true), agent())).toBe(true)
    expect(showsModel(voxloom(false), agent())).toBe(false)
    expect(showsModel(voxloom(true), agent({ owned: false }))).toBe(false)
    expect(showsModel(voxloom(true), agent({ kind: "a2a" }))).toBe(false)
    const { model: _model, ...unknown } = agent()
    expect(showsModel(voxloom(true), unknown)).toBe(false)
    expect(showsModel(voxloom(true), null)).toBe(false)
  })

  test("Default names today's default; a pinned model that went away stays visible, marked and not choosable", () => {
    expect(modelOptions(TWO, { kind: "default" })).toEqual([{ value: FOLLOW_DEFAULT_VALUE, label: "Default (now Fast)" }, { value: "m1", label: "Fast" }, { value: "m2", label: "Big" }])
    expect(modelValue({ kind: "default" })).toBe(FOLLOW_DEFAULT_VALUE)
    expect(modelValue({ kind: "pinned", id: "m2" })).toBe("m2")
    const gone = modelOptions(TWO, { kind: "pinned", id: "old" })
    expect(gone.at(-1)).toEqual({ value: "old", label: "old (no longer available)", disabled: true })
    expect(modelOptions([], { kind: "default" })[0]!.label).toBe("Default model")
  })

  test("a failed change says why and what to do", () => {
    expect(modelChangeText({ code: "revision_conflict", message: "x" })).toContain("Pick the model again")
    expect(modelChangeText({ code: "scope_required", message: "x" })).toContain("voxloom login")
    expect(modelChangeText({ code: "unavailable", message: "VoxLoom is not reachable." })).toContain("Check that VoxLoom is running")
    expect(modelChangeText({ code: "weird", message: "Odd." })).toBe("The model was not changed: Odd. (weird)")
  })
})

describe("toAgentView: the model of an owned Agent", () => {
  const row = (extra: Record<string, unknown>) => ({ ref: "o/a", ownerAccountId: "o", agentId: "a", revision: 1, name: "S", access: "off", serviceProfile: "x", kind: "local", enabled: true, callable: { submitTask: true, getTask: true, update: true }, ...extra }) as never
  test("pinned id, following the default, nothing for someone else's Agent or an unreadable id", () => {
    expect(toAgentView(row({ modelSource: "explicit", modelId: "m2" }), "o").model).toEqual({ kind: "pinned", id: "m2" })
    expect(toAgentView(row({ modelSource: "platform_default" }), "o").model).toEqual({ kind: "default" })
    expect(toAgentView(row({ modelSource: "explicit", modelId: "m2" }), "someone-else")).not.toHaveProperty("model")
    expect(toAgentView(row({ modelSource: "explicit", modelId: "bad\nid" }), "o")).not.toHaveProperty("model")
    expect(toAgentView(row({}), "o")).not.toHaveProperty("model")
  })
  test("thinkingEffort: a level, auto or null for the owner; nothing for someone else's Agent or an unknown value", () => {
    expect(toAgentView(row({ thinkingEffort: "high" }), "o").thinkingEffort).toBe("high")
    expect(toAgentView(row({ thinkingEffort: "auto" }), "o").thinkingEffort).toBe("auto")
    expect(toAgentView(row({ thinkingEffort: null }), "o").thinkingEffort).toBeNull()
    expect(toAgentView(row({ thinkingEffort: "sideways" }), "o")).not.toHaveProperty("thinkingEffort")
    expect(toAgentView(row({ thinkingEffort: "high" }), "someone-else")).not.toHaveProperty("thinkingEffort")
    expect(toAgentView(row({}), "o")).not.toHaveProperty("thinkingEffort")
  })
})

describe("toModelChoices: the reasoning control", () => {
  test("only known levels cross, deduplicated and in order; a row without usable levels offers no control", () => {
    expect(toModelChoices([{ modelId: "a", reasoning: { levels: ["high", "low", "high", "sideways", 3, "none"], default: "low", offAllowed: false } }])).toEqual([
      { id: "a", label: "a", isDefault: false, reasoning: { levels: ["high", "low", "none"], default: "low", offAllowed: false } },
    ])
    expect(toModelChoices([{ modelId: "b", reasoning: { levels: [] } }, { modelId: "c", reasoning: { levels: ["sideways"] } }, { modelId: "d", reasoning: null }, { modelId: "e" }])).toEqual([
      { id: "b", label: "b", isDefault: false }, { id: "c", label: "c", isDefault: false }, { id: "d", label: "d", isDefault: false }, { id: "e", label: "e", isDefault: false },
    ])
  })
  test("explicit off support adds none; the default must be supported; only the first 16 entries are read", () => {
    expect(toModelChoices([{ modelId: "a", reasoning: { levels: ["low"], default: "high", offAllowed: true } }])[0]!.reasoning).toEqual({ levels: ["none", "low"] })
    expect(toModelChoices([{ modelId: "a", reasoning: { levels: [], offAllowed: true } }])[0]!.reasoning).toEqual({ levels: ["none"] })
    expect(toModelChoices([{ modelId: "a", reasoning: { levels: ["low"], offAllowed: false } }])[0]!.reasoning).toEqual({ levels: ["low"], offAllowed: false })
    expect(toModelChoices([{ modelId: "a", reasoning: { levels: [...Array.from({ length: 16 }, () => "sideways"), "high"] } }])[0]).not.toHaveProperty("reasoning")
  })
})

describe("the Agent's thinking effort in the conversation header", () => {
  const bot: BotView = { id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: { conversations: true, approvals: true, streaming: true, taskGrouping: true, bundles: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: false, models: true }, removable: false, hasKey: false }
  const agent = (over: Partial<AgentView> = {}): AgentView => ({ ref: "o/a", ownerAccountId: "o", agentId: "a", name: "Scout", enabled: true, owned: true, callable: true, model: { kind: "default" }, thinkingEffort: null, ...over })
  const PROFILE: ModelReasoningView = { levels: ["none", "low", "medium", "high"], default: "medium" }
  const CHOICES: ModelChoiceView[] = [{ id: "m1", label: "Fast", isDefault: true, reasoning: PROFILE }, { id: "m2", label: "Big", isDefault: false, reasoning: { levels: ["low", "high"], offAllowed: false } }, { id: "m3", label: "Flat", isDefault: false }]

  test("shown only with the model select's conditions, a reported effort, and an effective model that offers levels", () => {
    expect(showsEffort(bot, agent(), CHOICES)).toBe(true)
    const { thinkingEffort: _effort, ...unreported } = agent()
    expect(showsEffort(bot, unreported, CHOICES)).toBe(false)
    expect(showsEffort(bot, agent({ model: { kind: "pinned", id: "m3" } }), CHOICES)).toBe(false)
    expect(showsEffort(bot, agent(), null)).toBe(false)
    expect(showsEffort(bot, agent({ owned: false }), CHOICES)).toBe(false)
    expect(showsEffort(bot, agent({ kind: "a2a" }), CHOICES)).toBe(false)
    expect(showsEffort({ ...bot, capabilities: { ...bot.capabilities!, models: false } }, agent(), CHOICES)).toBe(false)
  })

  test("the effective model's profile: pinned by id, following the default by the flag", () => {
    expect(effectiveReasoning(CHOICES, { kind: "default" })).toEqual(PROFILE)
    expect(effectiveReasoning(CHOICES, { kind: "pinned", id: "m2" })).toEqual({ levels: ["low", "high"], offAllowed: false })
    expect(effectiveReasoning(CHOICES, { kind: "pinned", id: "gone" })).toBeUndefined()
  })

  test("null and auto always pass; a level must be listed; Off needs the model to allow it", () => {
    expect(effortSupported(PROFILE, null)).toBe(true)
    expect(effortSupported(PROFILE, "auto")).toBe(true)
    expect(effortSupported(undefined, null)).toBe(true)
    expect(effortSupported(undefined, "low")).toBe(false)
    expect(effortSupported(PROFILE, "none")).toBe(true)
    expect(effortSupported({ levels: ["none", "low"], offAllowed: false }, "none")).toBe(false)
    expect(effortSupported(PROFILE, "ultra")).toBe(false)
  })

  test("the options: Default first naming the model's default, the offered levels, Auto last; Off hidden when forbidden; an unsupported current value stays visible, disabled", () => {
    expect(effortOptions(PROFILE, null)).toEqual([
      { value: "", label: "Default (Medium)" }, { value: "none", label: "Disable thinking" }, { value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }, { value: "auto", label: "Auto (let the model decide)" },
    ])
    expect(effortOptions({ levels: ["low", "high"], offAllowed: false }, "none")).toEqual([
      { value: "", label: "Default" }, { value: "low", label: "Low" }, { value: "high", label: "High" }, { value: "auto", label: "Auto (let the model decide)" }, { value: "none", label: "Disable thinking (not supported by this model)", disabled: true },
    ])
    expect(effortOptions({ levels: ["low"] }, "ultra").at(-1)).toEqual({ value: "ultra", label: "Ultra (not supported by this model)", disabled: true })
    expect(effortValue(null)).toBe("")
    expect(effortValue("high")).toBe("high")
  })

  test("a failed change says why and what to do", () => {
    expect(effortChangeText({ code: "effort_unsupported", message: "Not offered." })).toBe("Not offered.")
    expect(effortChangeText({ code: "revision_conflict", message: "x" })).toContain("Pick the effort again")
    expect(effortChangeText({ code: "scope_required", message: "x" })).toContain("voxloom login")
    expect(effortChangeText({ code: "unavailable", message: "VoxLoom is not reachable." })).toContain("Check that VoxLoom is running")
    expect(effortChangeText({ code: "weird", message: "Odd." })).toBe("The thinking effort was not changed: Odd. (weird)")
  })
})

describe("the New Agent dialog's thinking effort", () => {
  const R1: ModelReasoningView = { levels: ["none", "low", "medium", "high"], default: "medium" }
  const R2: ModelReasoningView = { levels: ["low", "high"], offAllowed: false }
  const RTWO = [{ id: "m1", label: "Fast", isDefault: true, reasoning: R1 }, { id: "m2", label: "Big", isDefault: false, reasoning: R2 }]
  const ready = run([open, named, listed(RTWO)])

  test("no effort by default; the selected model's profile decides; a pick is a new submission", () => {
    expect(ready.effort).toBeNull()
    expect(dialogReasoning(ready)).toEqual(R1)
    expect(chosenEffort(ready)).toBeUndefined()
    const picked = run([{ type: "effort", value: "high", submission: "sub-e" }], ready)
    expect(picked.effort).toBe("high")
    expect(picked.submission).toBe("sub-e")
    expect(chosenEffort(picked)).toBe("high")
    expect(run([{ type: "effort", value: "ultra", submission: "s" }], ready)).toBe(ready)
    expect(run([{ type: "effort", value: null, submission: "s" }], picked).effort).toBeNull()
  })

  test("switching to a model that does not offer the effort goes back to the model default; a shared level survives", () => {
    const picked = run([open, named, listed(RTWO), { type: "effort", value: "none", submission: "s" }])
    const switched = run([{ type: "model", id: "m2", submission: "s2" }], picked)
    expect(switched.effort).toBeNull()
    expect(chosenEffort(switched)).toBeUndefined()
    const kept = run([open, named, listed(RTWO), { type: "effort", value: "high", submission: "s" }, { type: "model", id: "m2", submission: "s2" }])
    expect(kept.effort).toBe("high")
  })

  test("a reload keeps a supported effort and drops one the selected model no longer offers", () => {
    const picked = run([open, named, listed(RTWO), { type: "effort", value: "medium", submission: "s" }])
    expect(run([listed(RTWO)], picked).effort).toBe("medium")
    expect(run([listed([{ id: "m1", label: "Fast", isDefault: true, reasoning: { levels: ["low"] } }])], picked).effort).toBeNull()
  })

  test("without a ready list or a profile there is no effort to pick", () => {
    const loading = run([open, named])
    expect(dialogReasoning(loading)).toBeUndefined()
    expect(run([{ type: "effort", value: "high", submission: "s" }], loading)).toBe(loading)
    const flat = run([open, named, listed([{ id: "m1", label: "Flat", isDefault: true }])])
    expect(dialogReasoning(flat)).toBeUndefined()
    expect(run([{ type: "effort", value: "high", submission: "s" }], flat)).toBe(flat)
  })
})

describe("toModelChoices: context window projection", () => {
  test("valid contextWindow and contextWindowSource cross; invalid or out-of-range values are dropped", () => {
    expect(toModelChoices({
      models: [
        { modelId: "magpie.codex-gpt-6.2-sol", label: "Codex", default: true, contextWindow: 272_000, contextWindowSource: "family_default" },
        { modelId: "bailian.ptg-qwen4-max", label: "Qwen4", contextWindow: 256_000, contextWindowSource: "explicit" },
        { modelId: "bad.small", label: "Small", contextWindow: 100, contextWindowSource: "explicit" },
        { modelId: "bad.source", label: "UnknownSource", contextWindow: 200_000, contextWindowSource: "guessed" },
        { modelId: "no.window", label: "NoWindow", contextWindowSource: "explicit" },
      ],
    })).toEqual([
      { id: "magpie.codex-gpt-6.2-sol", label: "Codex", isDefault: true, contextWindow: 272_000, contextWindowSource: "family_default" },
      { id: "bailian.ptg-qwen4-max", label: "Qwen4", isDefault: false, contextWindow: 256_000, contextWindowSource: "explicit" },
      { id: "bad.small", label: "Small", isDefault: false },
      { id: "bad.source", label: "UnknownSource", isDefault: false, contextWindow: 200_000 },
      { id: "no.window", label: "NoWindow", isDefault: false },
    ])
  })
})
