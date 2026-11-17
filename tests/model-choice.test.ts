// The page's side of choosing a model: the catalog projection, the New Agent dialog's model state, and the first-run welcome.
import { describe, expect, test } from "bun:test"
import { toModelChoices, MODEL_LIST_MAX } from "../src/main/model-catalog.ts"
import type { AppStatus, BotView } from "../src/shared/model.ts"
import { canCreate, chosenModel, lacksModel, modelLabel, newAgentReducer, problemOf, type NewAgentDialog, type NewAgentState } from "../src/renderer/state/new-agent.ts"
import { welcome, WELCOME_TITLE } from "../src/renderer/state/welcome.ts"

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
const listed = (models: Array<{ id: string; label: string; isDefault: boolean }>) => ({ type: "models_loaded" as const, outcome: { status: "listed" as const, models } })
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
  const bot: BotView = { id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: null, removable: false, hasKey: false }
  const status = (over: Partial<AppStatus["sidecar"]> = {}, rest: Partial<AppStatus> = {}): AppStatus => ({
    sidecar: { state: "running", bundled: { version: "1.0.0" }, ready: { executor: "connected", model: "missing", agent: "Assistant" }, ...over },
    login: "ok", consoleAvailable: true, dataDir: null, shortcut: { state: "active", accelerator: "Alt+Space" } as never, versions: { app: "1", sdk: "1", apiMajor: 1, apiRevision: 4 }, ...rest,
  })

  test("shown while the bundled VoxLoom runs without a model, with the button, the terminal way and the Console", () => {
    const shown = welcome(status(), bot, { canAddModel: true })!
    expect(shown.title).toBe(WELCOME_TITLE)
    expect(shown.text).toContain("came with Flybots")
    expect(shown.text).toContain("secure window")
    expect(shown).toMatchObject({ addModel: true, console: true })
    expect(shown.command).toContain("provisions add-provider")
    const { bundled: _bundled, ...unbundled } = status().sidecar
    expect(welcome({ ...status(), sidecar: unbundled }, bot, { canAddModel: false })!.text).toContain("restart Flybots")
  })

  test("not shown once there is a model, before VoxLoom runs, when signed out, or for an A2A bot", () => {
    expect(welcome(status({ ready: { executor: "connected", model: "ready", agent: "A" } }), bot, { canAddModel: true })).toBeNull()
    expect(welcome(status({ state: "starting" }), bot, { canAddModel: true })).toBeNull()
    expect(welcome(status({}, { login: "not_logged_in" }), bot, { canAddModel: true })).toBeNull()
    expect(welcome(status(), { ...bot, kind: "a2a" }, { canAddModel: true })).toBeNull()
    expect(welcome(null, bot, { canAddModel: true })).toBeNull()
  })
})
