import { describe, expect, test } from "bun:test"
import type { BundlePlanView } from "../src/shared/model.ts"
import { bundleErrorText, describeImported, describePlan, exportReducer, importReducer, INTEGRITY_LINE, KNOWLEDGE_OPTIONS, MEMORY_OPTIONS, NEVER_TRAVELS, pendingHandle, PLAN_CHANGED_NOTICE, type ExportState, type ImportState } from "../src/renderer/state/bundles.ts"

const agent = { ownerAccountId: "o", agentId: "a", name: "Helper" }
const plan = (over: Partial<BundlePlanView> = {}): BundlePlanView => ({
  agentName: "Research helper", skills: [{ name: "summarize" }],
  mcpServers: [{ serverId: "docs", url: "https://docs.example/mcp", readOnly: true, credentialState: "credential_missing", action: "create", localServerId: "docs" }],
  model: { requested: "big", effective: "small", resolution: "substituted", backup: null }, memory: { records: 3, agent: 2, person: 1 },
  knowledge: [{ index: 0, name: "Team wiki", source: "dingtalk" }], warnings: [{ code: "model_substituted", detail: "requested=big" }], integrity: "sha256-pinned, unsigned", confirm: "a".repeat(64), ...over,
})
const file = (over: Partial<BundlePlanView> = {}) => ({ handle: "h".repeat(32), fileName: "x.vxagent", size: 2048, plan: plan(over) })

describe("export dialog", () => {
  const open = (): ExportState => exportReducer(null, { type: "open", botId: "voxloom", agent })

  test("opens with nothing leaving the machine (memory none, knowledge none) and says what each choice does", () => {
    expect(open()).toMatchObject({ phase: "choose", memory: "none", knowledge: "none", error: null, agent })
    expect(MEMORY_OPTIONS.map((option) => option.value)).toEqual(["none", "agent", "agent+person"])
    expect(KNOWLEDGE_OPTIONS.map((option) => option.value)).toEqual(["none", "describe"])
    for (const option of [...MEMORY_OPTIONS, ...KNOWLEDGE_OPTIONS]) expect(option.sentence.split(".").filter(Boolean)).toHaveLength(1)
    expect(NEVER_TRAVELS).toMatch(/credentials.*knowledge content.*sensitive.*conversations/u)
    expect(INTEGRITY_LINE).toContain("not signed")
  })
  test("choices change only while choosing; saving then done shows the file name and size", () => {
    let s = exportReducer(open(), { type: "memory", value: "agent+person" })
    s = exportReducer(s, { type: "knowledge", value: "describe" })
    expect(s).toMatchObject({ memory: "agent+person", knowledge: "describe" })
    s = exportReducer(s, { type: "saving" })
    expect(exportReducer(s, { type: "memory", value: "none" })).toMatchObject({ memory: "agent+person" })
    s = exportReducer(s, { type: "result", outcome: { saved: true, fileName: "a.vxagent", size: 10, sha256: "x" } })
    expect(s).toMatchObject({ phase: "done", saved: { fileName: "a.vxagent", size: 10 } })
  })
  test("a cancelled save dialog returns to the choices without a message; a failure is shown in words", () => {
    const saving = exportReducer(open(), { type: "saving" })
    expect(exportReducer(saving, { type: "result", outcome: { saved: false } })).toMatchObject({ phase: "choose", error: null })
    const failed = exportReducer(saving, { type: "failed", error: { code: "scope_required", message: "x" } })
    expect(failed).toMatchObject({ phase: "choose" })
    expect((failed as { error: string }).error).toContain("management key")
  })
  test("late results after the dialog was closed change nothing", () => {
    expect(exportReducer(null, { type: "result", outcome: { saved: false } })).toBeNull()
    expect(exportReducer(open(), { type: "close" })).toBeNull()
  })
})

describe("error words", () => {
  test("a usage key, a non-owner, a too-large file and unknown codes", () => {
    expect(bundleErrorText({ code: "scope_required", message: "m" }, "export")).toContain("voxloom login")
    expect(bundleErrorText({ code: "not_found", message: "Agent not found." }, "export")).toContain("only an Agent you own")
    expect(bundleErrorText({ code: "not_found", message: "This import is no longer pending." }, "import")).toBe("This import is no longer pending.")
    expect(bundleErrorText({ code: "payload_too_large", message: "This file is 80 MB; at most 72 MB." }, "import")).toContain("72 MB")
    expect(bundleErrorText({ code: "weird", message: "boom" }, "import")).toBe("boom (weird)")
  })
})

describe("import dialog", () => {
  const picking = (): ImportState => importReducer(null, { type: "start", botId: "voxloom" })

  test("start, then the plan (not the bytes) is shown; cancelling the open dialog closes it", () => {
    const s = importReducer(picking(), { type: "previewed", outcome: { status: "ready", ...file() } })
    expect(s).toMatchObject({ step: "plan", file: { fileName: "x.vxagent", plan: { confirm: "a".repeat(64) } } })
    expect(importReducer(picking(), { type: "previewed", outcome: { status: "cancelled" } })).toBeNull()
  })
  test("a refused preview is shown in words with what to do", () => {
    const s = importReducer(picking(), { type: "preview_failed", error: { code: "scope_required", message: "m" } })
    expect(s).toMatchObject({ step: "failed" })
    expect((s as { error: string }).error).toContain("management key")
  })
  test("confirm, then imported shows the result; the file is no longer held", () => {
    let s = importReducer(picking(), { type: "previewed", outcome: { status: "ready", ...file() } })
    s = importReducer(s, { type: "confirming" })
    expect(s).toMatchObject({ step: "importing" })
    expect(pendingHandle(s)).toBeNull() // the handle was used up by the confirm
    s = importReducer(s, { type: "confirmed", outcome: { status: "imported", result: { agent: { ownerAccountId: "o", agentId: "n", ref: "o/n", name: "N" }, skills: 1, mcpServersWithoutCredential: [], memory: null, knowledgeToBind: 0, warnings: [] } } })
    expect(s).toMatchObject({ step: "done", file: null, result: { agent: { ref: "o/n" } } })
  })
  test("plan_changed shows the new plan under the new handle with the notice; nothing was imported", () => {
    let s = importReducer(picking(), { type: "previewed", outcome: { status: "ready", ...file() } })
    s = importReducer(s, { type: "confirming" })
    s = importReducer(s, { type: "confirmed", outcome: { status: "plan_changed", handle: "n".repeat(32), fileName: "x.vxagent", size: 2048, plan: plan({ confirm: "b".repeat(64) }) } })
    expect(s).toMatchObject({ step: "plan", notice: PLAN_CHANGED_NOTICE, file: { handle: "n".repeat(32), plan: { confirm: "b".repeat(64) } } })
    expect(PLAN_CHANGED_NOTICE).toContain("changed")
    expect(pendingHandle(s)).toBe("n".repeat(32))
  })
  test("closing while a plan is shown has a handle to drop; in every other step there is none", () => {
    const ready = importReducer(picking(), { type: "previewed", outcome: { status: "ready", ...file() } })
    expect(pendingHandle(ready)).toBe("h".repeat(32))
    expect(pendingHandle(picking())).toBeNull()
    expect(pendingHandle(null)).toBeNull()
    expect(pendingHandle(importReducer(ready, { type: "confirming" }))).toBeNull()
    expect(importReducer(ready, { type: "close" })).toBeNull()
  })
  test("a failed confirm says so and holds nothing; stale results after closing are ignored", () => {
    let s = importReducer(importReducer(picking(), { type: "previewed", outcome: { status: "ready", ...file() } }), { type: "confirming" })
    s = importReducer(s, { type: "confirm_failed", error: { code: "unavailable", message: "VoxLoom is not running." } })
    expect(s).toMatchObject({ step: "failed", file: null, error: "VoxLoom is not running." })
    expect(importReducer(null, { type: "confirmed", outcome: { status: "plan_changed", handle: "n".repeat(32), fileName: "f", size: 1, plan: plan() } })).toBeNull()
  })
})

describe("the plan in plain language", () => {
  const text = (p: BundlePlanView): string => describePlan(p).map((section) => `${section.title}: ${section.lines.map((line) => line.text).join(" | ")}`).join("\n")

  test("names the Agent, the skills, the tool server that arrives without credentials, the substituted model, the memory and the knowledge to re-bind", () => {
    const out = text(plan())
    expect(out).toContain("A new Agent named “Research helper” will be created in your account")
    expect(out).toContain("summarize")
    expect(out).toContain("arrives without credentials")
    expect(out).toContain("“big” is not available here, so the Agent will use “small” instead")
    expect(out).toContain("3 memory records will be added (Agent 2, personal 1)")
    expect(out).toContain("“Team wiki” (dingtalk): not available here")
    expect(out).toContain("set these up again in VoxLoom")
    expect(out).toContain("model_substituted: requested=big")
    expect(out).toContain("sha256-pinned, unsigned")
    expect(out).toContain("not signed")
  })
  test("a plain plan: same model, no memory, no knowledge, no servers, no warnings", () => {
    const out = text(plan({ skills: [], mcpServers: [], memory: null, knowledge: [], warnings: [], model: { requested: "m", effective: "m", resolution: "same", backup: null } }))
    expect(out).toContain("No skills.")
    expect(out).toContain("No tool servers.")
    expect(out).toContain("m (available here).")
    expect(out).toContain("No memory in this file.")
    expect(out).not.toContain("Knowledge:")
    expect(out).not.toContain("Warnings:")
  })
  test("a write-capable tool server is called out", () => {
    const sections = describePlan(plan({ mcpServers: [{ serverId: "ops", url: "https://ops.example", readOnly: false, credentialState: "none", action: "rename", localServerId: "ops-2" }] }))
    const line = sections.find((section) => section.title === "Tool servers")!.lines[0]!
    expect(line.tone).toBe("warn")
    expect(line.text).toContain("can write")
    expect(line.text).toContain("created as ops-2")
  })
  test("values from the file are plain strings (the view renders text, never markup)", () => {
    const out = text(plan({ agentName: "<img src=x onerror=alert(1)>" }))
    expect(out).toContain("<img src=x onerror=alert(1)>")
  })
  test("after an import: what to do next", () => {
    const lines = describeImported({ agent: { ownerAccountId: "o", agentId: "n", ref: "o/n", name: "N" }, skills: 1, mcpServersWithoutCredential: ["docs"], memory: { state: "imported", created: 2, alreadyPresent: 1, refused: 0 }, knowledgeToBind: 1, warnings: [] })
    expect(lines.join("\n")).toContain("“N” was created.")
    expect(lines.join("\n")).not.toContain("and selected")
    expect(lines.join("\n")).toContain("Add credentials in VoxLoom for: docs")
    expect(lines.join("\n")).toContain("Set up 1 knowledge base again")
    expect(lines.join("\n")).toContain("Memory: 2 records added, 1 already present")
  })
})
