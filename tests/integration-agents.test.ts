// F4b against a REAL `voxloom up`, started from the sibling checkout's committed tree at the vendored commit (see
// tests/voxloom-source.ts). That VoxLoom has no model configured. What runs for real here, through the app's own main-process
// handlers: listing the (empty, then non-empty) skill library, creating an Agent (a model-less server refuses it with
// `default_model_unavailable`: see the test for exactly what it answers), attaching a library skill to an Agent that exists
// (confirm-tier Change, approved with its digest only after the proposal was checked), the library changing under the dialog,
// and a run of a setup conversation carrying the interview note.
// NOT real here: creating an Agent through the APP's path (it needs a model: the Agent used for the attach tests is made on the
// owner door with the explicit `platform:default` model, the way tests/integration-changes.test.ts does), a model actually
// conducting the interview, and the proposal-mismatch FLOW (a real server lists what it is asked to attach, so a mismatching
// proposal is only produced by the fakes in tests/new-agent.test.ts; here the real Change's labels are fed to proposalMatches).
import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { proposalMatches } from "../src/main/agent-creation.ts"
import { createCore } from "../src/main/core.ts"
import type { RunSink } from "../src/main/runs.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import { ONBOARDING_NOTE } from "../src/shared/onboarding.ts"
import type { AgentView, ChangeView, NewAgentOutcome, Result, RunStartView, RunStreamMessage, SkillsListOutcome } from "../src/shared/model.ts"
import { problemOf } from "../src/renderer/state/new-agent.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { committedVoxloomProblem, extractCommittedVoxloom } from "./voxloom-source.ts"

afterAll(cleanup)

const problem = committedVoxloomProblem()
if (problem !== null) console.warn(`[integration-agents] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip

const main = { sink: { send: () => true }, surface: "main" as const }
const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }
const SUBMISSION = "5d18ce47-0000-4000-8000-000000000001"

suite("New Agent, skills and setup mode against the real VoxLoom at the vendored commit", () => {
  test("library, creation without a model, attach with approval, a changed library, and a setup run", async () => {
    const source = extractCommittedVoxloom()
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    const dataDir = join(dir, "d")
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const core = createCore({ sidecar: { binSetting: bin, dataDir, env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined })
    const call = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, main)
    const door = (fn: (backend: any) => Promise<any>): Promise<any> => core.registry.call("voxloom", fn)
    /** `voxloom skill-library …` on the same data directory: the supported way to install into the owner's library. */
    const library = (...args: string[]): void => { execFileSync(bin, ["--data-dir", dataDir, "skill-library", ...args, "--account", owner, "--json"], { env: env as never }) }
    let owner = ""
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 20_000, "login")

      // 0. The capability reaches the UI's gates.
      const bots = ok<Array<{ capabilities: { librarySkills: boolean; changes: boolean } }>>(await call(CHANNELS.botsList))
      expect(bots[0]!.capabilities).toMatchObject({ librarySkills: true, changes: true })
      const before = ok<AgentView[]>(await call(CHANNELS.agentsList, { botId: "voxloom" }))
      owner = before[0]!.ownerAccountId

      // 1. An empty library is a valid answer.
      expect(ok<SkillsListOutcome>(await call(CHANNELS.skillsList, { botId: "voxloom" }))).toEqual({ status: "listed", skills: [] })

      // 2. Creating an Agent on a server with no model: what it actually answers. The server's refusal arrives as `invalid_request`
      //    whose message starts with the sentinel `default_model_unavailable`; the app turns it into that code, nothing is created, and
      //    the same submission asked again is refused the same way (no half state, no second attempt behind the user's back).
      for (let attempt = 0; attempt < 2; attempt++) {
        const refused = await call(CHANNELS.agentsCreate, { botId: "voxloom", submission: SUBMISSION, name: "Scout", purpose: "Plan trips", skills: [] }) as { ok: false; error: { code: string; message: string } }
        expect(refused.ok).toBe(false)
        expect(refused.error.code).toBe("default_model_unavailable")
        expect(refused.error.message).toContain("no Agent was created")
        const words = problemOf(refused.error, "create", dataDir)
        expect(words.text).toContain("press Create again")
        expect(words.fix).toEqual({ kind: "command", command: expect.stringContaining(`--data-dir "${dataDir}" provisions add-provider`) })
      }
      expect(ok<AgentView[]>(await call(CHANNELS.agentsList, { botId: "voxloom" })).map((agent) => agent.name)).toEqual(["Assistant"])

      // 3. A library skill installed through the supported CLI shows with its description and access level.
      const skillDir = join(dir, "src-skills", "pdf-reader")
      mkdirSync(skillDir, { recursive: true })
      writeFileSync(join(skillDir, "SKILL.md"), "---\nname: pdf-reader\ndescription: Reads PDFs\n---\nRead PDFs carefully.\n")
      library("install", skillDir)
      const listed = ok<SkillsListOutcome>(await call(CHANNELS.skillsList, { botId: "voxloom" }))
      expect(listed).toMatchObject({ status: "listed", skills: [{ name: "pdf-reader", description: "Reads PDFs", level: expect.stringMatching(/^(read|write|high)$/u) }] })

      // 4. An Agent that exists (made on the owner door with an explicit model: the app's own path needs a real default model).
      const made = await door((b) => b.createChange({ tool: "create_agent", args: { name: "Scout", model: "platform:default", idempotencyKey: "f4b-scout" } }))
      const ref: string = made.result.ref

      // 5. The real proposal is what proposalMatches reads (its machine fields on a server that has `changeFields`; its labels only on one that
      // does not, which is what a pre-V4 commit is): exactly the shown set matches, a superset or subset does not.
      const reading = { legacyLabels: (await door((b) => b.meta())).capabilities?.changeFields !== true }
      const probe = await door((b) => b.createChange({ tool: "attach_agent_skills", args: { ref, expectedRevision: made.result.revision, skills: ["pdf-reader"] } }))
      expect(probe.change).toMatchObject({ tier: "confirm", state: "pending", tool: "attach_agent_skills" })
      expect(proposalMatches(probe.change, ["pdf-reader"], reading)).toBe(true)
      expect(proposalMatches(probe.change, ["pdf-reader", "web-notes"], reading)).toBe(false)
      expect(proposalMatches(probe.change, ["web-notes"], reading)).toBe(false)
      await door((b) => b.decideChange(probe.change.changeId, { decision: "reject", digest: probe.change.digest }))

      // 6. Attach through the app's path: created for the live revision, checked, approved with the digest, applied; the Agent moved on.
      const attached = ok<NewAgentOutcome>(await call(CHANNELS.agentsAttachSkills, { botId: "voxloom", ref, skills: ["pdf-reader"] }))
      expect(attached).toMatchObject({ status: "done", attached: ["pdf-reader"], agent: { ref, name: "Scout" } })
      const applied = ok<ChangeView[]>(await call(CHANNELS.changesList, { botId: "voxloom", state: "applied" }))
      expect(applied.some((change) => change.items.some((item) => item.label.includes("pdf-reader")) && change.state === "applied")).toBe(true)
      const after = (await door((b) => b.agents())).find((agent: { ref: string }) => agent.ref === ref)
      expect(after.revision).toBeGreaterThan(made.result.revision)
      // That the Agent now has the skill is what the server's own applied Change says (revision moved, state applied, its outcome line):
      // neither the SDK nor `voxloom skill list` (platform Agents only) reads an account Agent's skills back, so nothing reads them directly.
      expect(applied.find((change) => change.items.some((item) => item.label.includes("pdf-reader")))!.outcome).toEqual(expect.any(String))

      // 7. The library changed under the dialog: a skill that is gone is the list-changed word, and no Change was created for it.
      library("remove", "pdf-reader")
      const pendingBefore = ok<ChangeView[]>(await call(CHANNELS.changesList, { botId: "voxloom" })).length
      expect(ok<NewAgentOutcome>(await call(CHANNELS.agentsAttachSkills, { botId: "voxloom", ref, skills: ["pdf-reader"] }))).toMatchObject({ status: "half", reason: "list_changed" })
      expect(ok<ChangeView[]>(await call(CHANNELS.changesList, { botId: "voxloom" })).length).toBe(pendingBefore)
      expect(ok<SkillsListOutcome>(await call(CHANNELS.skillsList, { botId: "voxloom" }))).toEqual({ status: "listed", skills: [] })

      // 8. A run of a setup conversation: the server accepts the `note` context item together with `management`; the run is admitted
      //    and ends at the missing model (nothing conducts an interview here).
      const assistant = before.find((agent) => agent.name === "Assistant")!
      ok(await call(CHANNELS.onboardingSet, { conversationId: "f4b-setup", on: true }))
      const messages: RunStreamMessage[] = []
      const sink: RunSink = { send: (_channel, message) => { messages.push(message); return true } }
      const started = ok<RunStartView>(await core.handlers[CHANNELS.runsStart]({ botId: "voxloom", agent: { ownerAccountId: assistant.ownerAccountId, agentId: assistant.agentId }, input: "hello", conversation: "f4b-setup", management: true }, { sink, surface: "main" }))
      expect(started.management).toEqual({ asked: true })
      expect(started.onboarding).toBe(true)
      await core.handlers[CHANNELS.runsAttach]({ botId: "voxloom", runId: started.runId }, { sink, surface: "main" })
      await waitFor(() => messages.some((message) => message.type === "end"), 40_000, "setup run end")
      const terminal = messages.flatMap((message) => (message.type === "event" && message.event.event.kind === "terminal" ? [message.event.event as { code: string; reasonCode?: string }] : []))[0]
      expect(terminal).toMatchObject({ code: "failed", reasonCode: "personal_model_unavailable" })
      // The server stores the run's input with the note rendered into it (the SDK's context rendering): the raw run view proves the note
      // was sent. What crosses to the page is only what the user typed, in the run view and in the history.
      const raw = await door((b) => b.getRun(started.runId))
      expect(raw.input).toContain(ONBOARDING_NOTE)
      expect(ok<{ input: string }>(await call(CHANNELS.runsGet, { botId: "voxloom", runId: started.runId })).input).toBe("hello")
      expect(started.input).toBe("hello")
      const turns = ok<Array<{ input: string; run: { input: string } }>>(await call(CHANNELS.conversationsRuns, { botId: "voxloom", conversationId: "f4b-setup" }))
      expect(turns.map((turn) => [turn.input, turn.run.input])).toEqual([["hello", "hello"]])
      expect(JSON.stringify(turns)).not.toContain("Never ask for passwords")
    } finally {
      await core.stop()
    }
  }, 300_000)
})
