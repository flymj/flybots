// F4b, the page's side: the New Agent dialog's reducer and its words, availability, setup-mode helpers, the rail refresh trigger.
import { describe, expect, test } from "bun:test"
import type { BotView, ChangeView, NewAgentOutcome } from "../src/shared/model.ts"
import { appReducer, initialState } from "../src/renderer/state/app-state.ts"
import { emptyChat } from "../src/renderer/state/chat.ts"
import { changesReducer, initialChanges, type ChangeEntry } from "../src/renderer/state/changes.ts"
import { canAttach, canCreate, doneText, halfText, needsListReload, newAgentAvailability, newAgentReducer, problemOf, tickedNames, NEEDS_NEWER_NEW_AGENT, NO_SKILLS_TEXT, type NewAgentDialog, type NewAgentState } from "../src/renderer/state/new-agent.ts"
import { canAskAgain, canStartSetup, newAgentListChanges, setupHint } from "../src/renderer/state/onboarding.ts"

const change = (partial: Partial<ChangeView> = {}): ChangeView => ({
  changeId: "chg-1", affects: null, origin: "model", summary: "s", items: [], fields: [], tier: "confirm", state: "pending", digest: "d1", createdAt: 1, expiresAt: 601_000, undoable: false, undoneAt: null, outcome: null, ...partial,
})
const NOW = 100_000
const caps = (over: Partial<NonNullable<BotView["capabilities"]>> = {}): BotView => ({ id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: { conversations: true, approvals: true, streaming: true, taskGrouping: true, bundles: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: false, models: false, ...over }, removable: false, hasKey: false })
const a2a: BotView = { id: "p", kind: "a2a", name: "Peer", capabilities: { conversations: false, approvals: false, streaming: false, taskGrouping: true, bundles: false, management: false, changes: false, hostApprovals: false, librarySkills: false, changeFields: false, activity: false, models: false }, removable: true, hasKey: false }

const agent = { ref: "o/a1", ownerAccountId: "o", agentId: "a1", name: "Scout" }
const run = (actions: Array<Parameters<typeof newAgentReducer>[1]>, from: NewAgentState = null): NewAgentState => actions.reduce(newAgentReducer, from)
const open = { type: "open" as const, botId: "voxloom", submission: "sub-1", dataDir: null, skills: true }
const loaded = { type: "skills_loaded" as const, outcome: { status: "listed" as const, skills: [{ name: "pdf-reader", description: "Reads PDFs", level: "write" as const }, { name: "web-notes", description: "Notes", level: "read" as const }] } }
const models = { type: "models_loaded" as const, outcome: { status: "listed" as const, models: [{ id: "m-default", label: "Default model", isDefault: true }, { id: "m-other", label: "Other model", isDefault: false }] } }
const ready = (): NewAgentDialog => run([open, models, loaded, { type: "name", value: "Scout", submission: "sub-2" }]) as NewAgentDialog

describe("New Agent availability (design D11)", () => {
  test("hidden for an A2A bot and for no bot; disabled with the reason on an old server; enabled otherwise", () => {
    expect(newAgentAvailability(null)).toEqual({ kind: "hidden" })
    expect(newAgentAvailability(a2a)).toEqual({ kind: "hidden" })
    expect(newAgentAvailability(caps({ changes: false }))).toEqual({ kind: "disabled", reason: NEEDS_NEWER_NEW_AGENT })
    expect(NEEDS_NEWER_NEW_AGENT).toContain("voxloom update")
    expect(newAgentAvailability({ ...caps(), capabilities: null, problem: "VoxLoom is not installed." })).toEqual({ kind: "disabled", reason: "VoxLoom is not installed." })
    expect(newAgentAvailability(caps())).toEqual({ kind: "enabled", skills: true })
    expect(newAgentAvailability(caps({ librarySkills: false, changeFields: false, activity: false, models: false }))).toEqual({ kind: "enabled", skills: false })
  })
})

describe("the New Agent dialog", () => {
  test("opens empty; the library is listed with every skill ticked; Create needs a name and a loaded list", () => {
    const first = run([open]) as NewAgentDialog
    expect(first).toMatchObject({ phase: "form", name: "", skills: { status: "loading" }, agent: null, problem: null })
    expect(canCreate(first)).toBe(false)
    const listed = run([loaded], first) as NewAgentDialog
    expect(tickedNames(listed)).toEqual(["pdf-reader", "web-notes"])
    expect(canCreate(listed)).toBe(false) // no name
    expect(canCreate(run([{ type: "name", value: "  ", submission: "x" }], listed) as NewAgentDialog)).toBe(false)
    expect(canCreate(ready())).toBe(true)
    expect(canCreate(run([{ type: "name", value: "x".repeat(121), submission: "y" }], ready()) as NewAgentDialog)).toBe(false)
    expect(canCreate(run([{ type: "purpose", value: "x".repeat(201), submission: "y" }], ready()) as NewAgentDialog)).toBe(false)
  })

  test("zero skills is valid, and an empty library says so plainly", () => {
    const empty = run([open, models, { type: "skills_loaded", outcome: { status: "listed", skills: [] } }, { type: "name", value: "Scout", submission: "s" }]) as NewAgentDialog
    expect(tickedNames(empty)).toEqual([])
    expect(canCreate(empty)).toBe(true)
    expect(NO_SKILLS_TEXT).toContain("library is empty")
    // It says how to add one, not only that it can be done "later".
    expect(NO_SKILLS_TEXT).toContain("ask the Agent")
    expect(NO_SKILLS_TEXT).not.toContain("Console")
    const unticked = run([{ type: "tick", name: "pdf-reader", on: false }, { type: "tick", name: "web-notes", on: false }], ready()) as NewAgentDialog
    expect(canCreate(unticked)).toBe(true)
  })

  test("a server that cannot list skills, or a list that failed, still lets the Agent be created", () => {
    const old = run([open, models, { type: "skills_loaded", outcome: { status: "unsupported", reason: "needs newer" } }, { type: "name", value: "S", submission: "s" }]) as NewAgentDialog
    expect(old.skills).toEqual({ status: "unavailable", reason: "needs newer" })
    expect(canCreate(old)).toBe(true)
    const failed = run([open, models, { type: "skills_failed", error: { code: "unavailable", message: "down" } }, { type: "name", value: "S", submission: "s" }]) as NewAgentDialog
    expect(failed.skills).toMatchObject({ status: "failed" })
    expect(canCreate(failed)).toBe(true)
    expect(run([{ ...open, skills: false }]) as NewAgentDialog).toMatchObject({ skills: { status: "unavailable" } })
  })

  test("editing mints a new submission id; a failed Create keeps it, so pressing Create again reuses the creation", () => {
    let state = ready()
    expect(state.submission).toBe("sub-2")
    state = run([{ type: "create" }, { type: "create_failed", error: { code: "unavailable", message: "VoxLoom did not answer." } }], state) as NewAgentDialog
    expect(state).toMatchObject({ phase: "form", submission: "sub-2", name: "Scout" })
    expect(state.problem?.text).toContain("press Create again")
    state = run([{ type: "purpose", value: "trips", submission: "sub-3" }], state) as NewAgentDialog
    expect(state).toMatchObject({ submission: "sub-3", problem: null })
  })

  test("default_model_unavailable: nothing was created, the reason, the command that fixes it today, and a typed place for an in-app button", () => {
    const state = run([{ type: "create" }, { type: "create_failed", error: { code: "default_model_unavailable", message: "VoxLoom has no model yet, so no Agent was created." } }], ready()) as NewAgentDialog
    expect(state.phase).toBe("form")
    expect(state.agent).toBeNull()
    expect(state.problem?.text).toContain("no Agent was created")
    expect(state.problem?.text).toContain("press Create again")
    expect(state.problem?.fix).toEqual({ kind: "command", command: expect.stringContaining("provisions add-provider") })
    expect(problemOf({ code: "default_model_unavailable", message: "m" }, "create", "/data dir").fix).toEqual({ kind: "command", command: expect.stringContaining('--data-dir "/data dir"') })
  })

  test("each error has words and a next step", () => {
    expect(problemOf({ code: "scope_required", message: "m" }, "create", null).text).toContain("usage key")
    expect(problemOf({ code: "scope_required", message: "m" }, "create", null).text).toContain("voxloom login")
    expect(problemOf({ code: "scope_required", message: "m" }, "attach", null).text).toContain("Retry attaching skills")
    expect(problemOf({ code: "unauthorized", message: "m" }, "create", null).text).toContain("voxloom login")
    expect(problemOf({ code: "unavailable", message: "VoxLoom is not running." }, "create", null).text).toContain("Check that VoxLoom is running")
    expect(problemOf({ code: "unsupported", message: "Creating an Agent needs a newer VoxLoom." }, "create", null).text).toContain("newer VoxLoom")
    expect(problemOf({ code: "idempotency_reconciliation_required", message: "m" }, "create", null).text).toContain("Agent list")
    expect(problemOf({ code: "weird", message: "odd" }, "create", null).text).toBe("odd (weird) You can press Create again.")
  })

  test("the half-created state: the Agent exists without skills, said exactly; retry and continue; never a rollback", () => {
    const half: NewAgentOutcome = { status: "half", agent, reason: "failed", error: { code: "unavailable", message: "VoxLoom did not answer." } }
    const state = run([{ type: "create" }, { type: "outcome", outcome: half }], ready()) as NewAgentDialog
    expect(state).toMatchObject({ phase: "half", agent, half: "failed" })
    expect(halfText(state)).toBe("“Scout” was created, but its skills were not attached. It exists and works without them. Retry attaching them, or continue without skills (you can add them later).")
    expect(state.problem?.text).toContain("Retry attaching skills")
    expect(canAttach(state)).toBe(true)
    // Retrying: attaching, then another failure returns to half with the new reason; a success ends the dialog.
    const again = run([{ type: "attach" }], state) as NewAgentDialog
    expect(again.phase).toBe("attaching")
    expect(canAttach(again)).toBe(false)
    const failedAgain = run([{ type: "attach_failed", error: { code: "revision_conflict", message: "The Agent moved." } }], again) as NewAgentDialog
    expect(failedAgain).toMatchObject({ phase: "half", half: "failed", agent })
    expect(run([{ type: "attach" }, { type: "outcome", outcome: { status: "done", agent, attached: ["pdf-reader"] } }], failedAgain)).toBeNull()
  })

  test("list changed: nothing was approved; the list comes back with the user's choices kept and new skills unticked; attaching again needs a tick", () => {
    const outcome: NewAgentOutcome = { status: "half", agent, reason: "list_changed" }
    expect(needsListReload(outcome)).toBe(true)
    expect(needsListReload({ status: "done", agent, attached: [] })).toBe(false)
    let state = run([{ type: "tick", name: "web-notes", on: false }, { type: "create" }, { type: "outcome", outcome }], ready()) as NewAgentDialog
    expect(state).toMatchObject({ phase: "half", half: "list_changed", problem: null })
    expect(halfText(state)).toContain("your skill library changed")
    expect(halfText(state)).toContain("nothing was approved")
    state = run([{ type: "skills_loaded", reload: true, outcome: { status: "listed", skills: [{ name: "pdf-reader", description: "", level: "write" }, { name: "web-notes", description: "", level: "read" }, { name: "brand-new", description: "", level: "high" }] } }], state) as NewAgentDialog
    expect(state.skills.status === "ready" && state.skills.rows.map((r) => [r.name, r.ticked])).toEqual([["pdf-reader", true], ["web-notes", false], ["brand-new", false]])
    expect(canAttach(run([{ type: "tick", name: "pdf-reader", on: false }], state) as NewAgentDialog)).toBe(false)
  })

  test("a done outcome of the first Create closes the dialog (the caller opens the conversation); stray actions are ignored", () => {
    expect(run([{ type: "create" }, { type: "outcome", outcome: { status: "done", agent, attached: [] } }], ready())).toBeNull()
    expect(doneText(agent, ["a", "b"])).toBe("“Scout” is ready. Skills attached: a, b.")
    expect(doneText(agent, [])).toBe("“Scout” is ready. No skills attached.")
    const state = ready()
    expect(newAgentReducer(state, { type: "outcome", outcome: { status: "done", agent, attached: [] } })).toBe(state) // not creating
    expect(newAgentReducer(state, { type: "attach" })).toBe(state)
    expect(newAgentReducer(null, { type: "create" })).toBeNull()
    expect(run([{ type: "close" }], state)).toBeNull()
    // Fields are frozen while a call is under way.
    const busy = run([{ type: "create" }], state) as NewAgentDialog
    expect(newAgentReducer(busy, { type: "name", value: "Other", submission: "z" })).toBe(busy)
    expect(newAgentReducer(busy, { type: "tick", name: "pdf-reader", on: false })).toBe(busy)
  })
})

describe("setup mode on the page", () => {
  test("the hint shows only for a VoxLoom conversation in setup mode, and says why when the Agent cannot propose", () => {
    expect(setupHint(caps(), [], [], "c1", "Scout")).toBeNull()
    expect(setupHint(caps(), ["c2"], [], "c1", "Scout")).toBeNull()
    expect(setupHint(a2a, ["c1"], [], "c1", "Scout")).toBeNull()
    expect(setupHint(caps(), ["c1"], [], null, "Scout")).toBeNull()
    expect(setupHint(caps(), ["c1"], [], "c1", "Scout")).toEqual({ text: expect.stringContaining("Scout is getting to know you"), warning: null })
    expect(setupHint(caps(), ["c1"], ["c1"], "c1", "Scout")?.warning).toContain("“Can manage VoxLoom” is off")
    expect(setupHint(caps({ management: false }), ["c1"], [], "c1", "Scout")?.warning).toContain("voxloom update")
  })

  test("the one-click start is offered for an empty setup conversation only", () => {
    expect(canStartSetup(["c1"], "c1", emptyChat)).toBe(true)
    expect(canStartSetup(["c1"], "c2", emptyChat)).toBe(false)
    expect(canStartSetup(["c1"], null, emptyChat)).toBe(false)
    expect(canStartSetup(["c1"], "c1", { ...emptyChat, turns: [{} as never] })).toBe(false)
  })

  test("the mode lives in app state as the main process reports it", () => {
    expect(appReducer(initialState, { type: "onboarding", conversations: ["c1"] }).onboarding).toEqual(["c1"])
    expect(initialState.onboarding).toEqual([])
  })

  test("Ask again is for an instructions Change from the model that was rejected, expired, stale or failed; never for a pending, applied or other Change", () => {
    const ins = (partial: Partial<ChangeView>) => change({ affects: "instructions", ...partial })
    expect(canAskAgain(ins({ state: "rejected" }), NOW)).toBe(true)
    expect(canAskAgain(ins({ state: "expired" }), NOW)).toBe(true)
    expect(canAskAgain(ins({ state: "stale" }), NOW)).toBe(true)
    expect(canAskAgain(ins({ state: "failed" }), NOW)).toBe(true)
    expect(canAskAgain(ins({ state: "pending", expiresAt: 50_000 }), NOW)).toBe(true) // past its expiry
    expect(canAskAgain(ins({ state: "pending" }), NOW)).toBe(false)
    expect(canAskAgain(ins({ state: "applied", undoneAt: 5 }), NOW)).toBe(false)
    expect(canAskAgain(ins({ state: "applied" }), NOW)).toBe(false)
    expect(canAskAgain(change({ state: "rejected" }), NOW)).toBe(false)
    expect(canAskAgain(ins({ state: "rejected", origin: "app" }), NOW)).toBe(false)
  })
})

describe("the rail refreshes when an Agent is created or deleted by conversation", () => {
  const entries = (...changes: ChangeView[]): Record<string, ChangeEntry> => changesReducer(initialChanges, { type: "seen", changes }).entries
  test("applied Agent-list Changes count once, from any source (a card, the inbox, a run's report)", () => {
    const created = change({ changeId: "c1", affects: "agents", state: "applied", tier: "direct", origin: "model" })
    const seen = new Set<string>()
    expect(newAgentListChanges(entries(created), seen)).toEqual(["c1"])
    expect(newAgentListChanges(entries(created), new Set(["c1"]))).toEqual([])
    expect(newAgentListChanges(entries({ ...created, undoneAt: 42 }), new Set(["c1"]))).toEqual(["c1:undo:42"])
    // A pending deletion does nothing until it is applied; the card's decision then moves it.
    const pending = change({ changeId: "d1", affects: "agents", state: "pending" })
    expect(newAgentListChanges(entries(pending), seen)).toEqual([])
    let state = changesReducer(initialChanges, { type: "seen", changes: [pending] })
    state = changesReducer(state, { type: "busy", id: "d1", action: "approve" })
    state = changesReducer(state, { type: "outcome", id: "d1", outcome: { status: "done", change: { ...pending, state: "applied" } } })
    expect(newAgentListChanges(state.entries, seen)).toEqual(["d1"])
    // Via the inbox list too.
    expect(newAgentListChanges(changesReducer(initialChanges, { type: "inbox_loaded", changes: [{ ...pending, state: "applied" }] }).entries, seen)).toEqual(["d1"])
  })
  test("instructions can change with a name in one receipt; unrelated and unapplied changes do not refresh", () => {
    const e = entries(change({ changeId: "a", affects: "instructions", state: "applied" }), change({ changeId: "b", affects: null, state: "applied" }), change({ changeId: "c", affects: "agents", state: "rejected" }), change({ changeId: "d", affects: "agents", state: "failed" }))
    expect(newAgentListChanges(e, new Set())).toEqual(["a"])
  })
})
