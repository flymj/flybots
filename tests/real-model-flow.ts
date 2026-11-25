// The flow of tests/integration-real-model.test.ts as a function, so that the same code path runs against a real provider (opt-in) and against
// the scripted local endpoint of tests/fake-model.ts (tests/integration-real-model-plumbing.test.ts). That file's header says what is
// deterministic and what depends on the model: `[model]` marks the latter in the comments below.
import { chmodSync, existsSync, lstatSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect } from "bun:test"
import { supportsModelExecutorState, type ChangeInfo } from "../vendor/voxloom-agent-client/src/index.ts"
import { createCore } from "../src/main/core.ts"
import type { RunSink } from "../src/main/runs.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import { ONBOARDING_FIRST_INPUT } from "../src/shared/onboarding.ts"
import type { ChangeView, RunActivityView, ModelAddOutcome, NewAgentOutcome, Result, SecureEndedView, SecureRequestView, SecureSubmitOutcome } from "../src/shared/model.ts"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import { sleep, tempDir, waitFor } from "./helpers.ts"
import { converse, filesContaining, OutputCapture, scrubbedError, scrubSecret, type Conversation, type RealModelConfig } from "./real-model-harness.ts"
import { extractVoxloomForTest, voxloomUnderTest } from "./voxloom-source.ts"

/**
 * VoxLoom's own credential store for a provider key: the provisions store under its data directory (the provisions core that
 * `add_model_provider` and `voxloom provisions add-provider` write through; src/control/model-provider-tool.ts hands the key to
 * `PlatformPort.addModelProvider`). It is the only place the key may legitimately be found. A run with a fake key (the plumbing test) showed it is exactly `<data-dir>/provisions.json`;
 * that one file is excluded, nothing else. The assertion at the end names the paths of any other file that holds the key, never the key.
 */
/**
 * Since VoxLoom's "syncUnmanagedRuntimeModels" (so that the Dream judge can reach a model) the engine also writes the model catalog for its
 * in-process Runtime, with the key, to `<dataDir>/runtime/runtime-credentials.json` (and the catalog without it to `runtime-models.json`).
 * That file is the engine's own credential store inside the engine's own data directory, written 0600, no different in kind from the provisions
 * store. It is allowed deliberately and only as that: the key may appear in exactly these two files, each must lie inside the engine data
 * directory and be readable by its owner alone. Everything else (logs, events, anything Flybots wrote or projected, settings.json, any other
 * file of the data directory) must stay clean.
 */
export const ALLOWED_KEY_FILES: readonly string[] = ["d/provisions.json", "d/runtime/runtime-credentials.json"]
export function allowedKeyFile(relativePath: string): boolean { return ALLOWED_KEY_FILES.includes(relativePath) }
/** The allowed files that exist: each must be under the engine data directory (no `..`, no symlink out) and mode 0600. Returns their relative paths. */
export function checkAllowedKeyFiles(root: string, dataDirName = "d"): string[] {
  const dataDir = realpathSync(join(root, dataDirName))
  const found: string[] = []
  for (const rel of ALLOWED_KEY_FILES) {
    const path = join(root, rel)
    if (!existsSync(path)) continue
    expect(lstatSync(path).isSymbolicLink()).toBe(false)
    expect(realpathSync(path).startsWith(`${dataDir}/`)).toBe(true)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    found.push(rel)
  }
  return found
}

const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }
const PERSONA = ["My name is Mei Lin. Please call me Mei.", "You are for planning my work week: calendar, priorities and short summaries.", "I like short answers in plain text, no more than five lines.", "Always give me the next action first. Never use emoji."]
/** One line per turn: status and event count only, never content. */
const turnLine = (label: string, turn: { run: { status: string }; eventKinds: string[]; terminal?: string }, index: number): void => console.log(`[integration-real-model]   ${label} turn ${index}: ${turn.run.status}${turn.terminal === undefined ? "" : ` (${turn.terminal})`}, ${turn.eventKinds.length} events`)
const step = (n: string, text: string): void => console.log(`[integration-real-model] step ${n}: ${text}`)

/** The server qualifies tool names by area (`voxloom_admin.update_agent`); the bare name or any qualified form of it. */
const isTool = (change: ChangeInfo, name: string): boolean => change.tool === name || change.tool.endsWith(`.${name}`)

export const FLOW_OPTIONS = { allowWorkingTree: true }

export async function runRealModelFlow(cfg: RealModelConfig, options: { allowWorkingTree?: boolean } = FLOW_OPTIONS): Promise<void> {
  const KEY = cfg.apiKey
  const secret = (text: string): string => scrubSecret(text, KEY)
  const capture = new OutputCapture()
  capture.install()
  const logged: string[] = []
  const source = extractVoxloomForTest(options)
  const dir = tempDir()
  const bin = join(dir, "voxloom")
  writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
  chmodSync(bin, 0o755)
  const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined, FLYBOTS_REAL_MODEL_API_KEY: undefined }
  const ended: SecureEndedView[] = []
  const desktop: DesktopHooks = { ...noDesktop, secureEnded: (view) => { ended.push(view) } }
  const core = createCore({ sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop, log: (message, error) => { logged.push(`${message} ${String(error)}`) } })
  const call = (channel: keyof typeof core.handlers, payload?: unknown, sink?: RunSink) => core.handlers[channel](payload, { sink: sink ?? { send: () => true }, surface: "main" })
  const secure = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "secure" })
  const door = <T>(fn: (backend: any) => Promise<T>): Promise<T> => core.registry.call("voxloom", fn)
  const startedAt = Date.now()
  const spent = (): string => `${Math.round((Date.now() - startedAt) / 1000)}s`
  let current: Conversation | null = null
  /** What was observed in the conversation of the current step, scrubbed. */
  const observed = (): string => secret(current?.observed() ?? "no conversation yet")
  const fail = (message: string): never => { throw new Error(secret(`${message}. Observed: ${observed()}`)) }

  /** Polls the server's Changes (raw, with tool and agent) for one that `match` accepts, running `say` turns until it does or the budget ends. */
  const until = async (conversation: Conversation, inputs: string[], turns: number, match: (change: ChangeInfo) => boolean, states: Array<"pending" | "applied">): Promise<{ change: ChangeInfo; turnsUsed: number } | null> => {
    for (let turn = 1; turn <= turns; turn++) {
      await conversation.say(inputs[Math.min(turn - 1, inputs.length - 1)]!)
      // The Change is recorded by the time the run settles; allow a short grace for the server to list it.
      for (let attempt = 0; attempt < 6; attempt++) {
        for (const state of states) {
          const found = (await door<ChangeInfo[]>((b) => b.listChanges({ state, limit: 100 }))).find((change) => change.origin === "model" && change.runId !== undefined && conversation.runIds.has(change.runId) && match(change))
          if (found !== undefined) return { change: found, turnsUsed: turn }
        }
        await sleep(500)
      }
    }
    return null
  }
  const agentsNow = async (): Promise<Array<{ ref: string; name: string; revision: number; agentId: string; ownerAccountId: string; enabled: boolean }>> => await door((b) => b.agents())

  try {
    await core.start()
    await waitFor(() => core.keys.login === "ok", 60_000, `login (sidecar ${JSON.stringify(core.sidecar.view)})`)
    expect(core.sidecar.view.ready).toMatchObject({ model: "missing" })
    console.log(`[integration-real-model] running against ${voxloomUnderTest(options)}; budgets ${JSON.stringify(cfg.budgets)}`)

    // ---- 1. Add a model with the real provider; the key only through the secure-input path. (deterministic, except that the provider must accept the config)
    step("1", "Add a model")
    const added = ok<ModelAddOutcome>(await call(CHANNELS.modelsAdd, { botId: "voxloom", values: { providerId: cfg.providerId, label: cfg.label, baseUrl: cfg.baseUrl, models: [cfg.modelId] } }))
    if (added.status !== "awaiting_key") fail(`Add a model did not reach the key step: ${added.status}${"message" in added ? ` (${added.message})` : ""}. Check FLYBOTS_REAL_MODEL_BASE_URL and FLYBOTS_REAL_MODEL_ID are valid for VoxLoom`)
    const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
    expect(view.fields.map((f) => f.name)).toEqual(["apiKey"])
    expect(await ok<SecureSubmitOutcome>(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: { apiKey: KEY } }))).toEqual({ status: "done" })
    await core.secure.whenIdle()
    expect(ended[0]).toMatchObject({ status: "applied" })
    await waitFor(() => core.sidecar.view.ready?.model === "ready", cfg.budgets.readyMs, `the server to report the model ready (sidecar ${JSON.stringify(core.sidecar.view.ready)}; ended ${JSON.stringify(ended).slice(0, 300)})`)
    step("1", `model ready (${spent()})`)
    // `model: ready` is VoxLoom's registry; the supervised executor reads its models only when it starts, and `voxloom up` replaces it
    // on a 2 s watcher tick (+ about 1 s to start). A run dispatched in that window fails with `executor_run_failed` ("model_id is not
    // authorized for coding"), and one dispatched while the watcher sees the executor busy keeps the replacement deferred (VoxLoom side, reported separately).
    // The app tells a user "within a few seconds"; this flow waits for the executor's own copy.
    const executorModels = join(dir, "d", "local-executor", "runtime", "runtime-models.json")
    // An engine with `modelExecutorState` says when the executor has the model (`executorCurrent`); an older one is judged by the executor's own file.
    const executorState = async (): Promise<boolean | undefined> => {
      try {
        const state = await core.registry.call("voxloom", async (backend) => (backend.modelsState === undefined || !supportsModelExecutorState(await backend.meta()) ? undefined : (await backend.modelsState()).executorCurrent))
        return state === null ? undefined : state
      } catch { return undefined }
    }
    if (await executorState() !== undefined) {
      let current = false
      await waitFor(() => { void executorState().then((v) => { current = v === true }); return current }, 30_000, "the engine to report executorCurrent after the model was added")
    } else await waitFor(() => { try { return readFileSync(executorModels, "utf8").includes(`"model": "${cfg.modelId}"`) } catch { return false } }, 30_000, "VoxLoom's executor to be replaced and read the new model (local-executor/runtime/runtime-models.json)")

    // ---- 2. Create an Agent through the app's creation path, no skills. (deterministic)
    step("2", "create the Agent")
    const created = ok<NewAgentOutcome>(await call(CHANNELS.agentsCreate, { botId: "voxloom", submission: "7e57c0de-0000-4000-8000-000000000001", name: "Pilot", purpose: "Plan my work week", skills: [] }))
    if (created.status !== "done") fail(`creating the Agent ended as ${created.status}`)
    if (created.status !== "done") return
    const pilot = created.agent
    const target = { ownerAccountId: pilot.ownerAccountId, agentId: pilot.agentId }
    const revisionOf = async (ref: string): Promise<number> => (await agentsNow()).find((a) => a.ref === ref)?.revision ?? -1
    const revisionCreated = await revisionOf(pilot.ref)

    // ---- 3. The setup conversation: the interview, then a pending `instructions` Change for this Agent. ([model]: that it interviews and proposes in budget)
    step("3", "setup interview")
    const setupId = "real-model-setup"
    ok(await call(CHANNELS.onboardingSet, { conversationId: setupId, on: true }))
    const setup = converse(call, { botId: "voxloom", agent: target, conversation: setupId, turnMs: cfg.budgets.turnMs, scrub: secret, onTurn: (turn, index) => turnLine("setup", turn, index) })
    current = setup
    const first = await setup.say(ONBOARDING_FIRST_INPUT)
    // Deterministic: the app attached the note and asked for the control plane (the run view says so on `start`; here the stream settled).
    expect(first.runId).toBeTruthy()
      const isInstructions = (change: ChangeInfo): boolean => change.agent?.agentId === pilot.agentId && change.items.some((item) => item.field === "instructions")
    const findNow = async (): Promise<ChangeInfo | undefined> => (await door<ChangeInfo[]>((b) => b.listChanges({ state: "pending", limit: 100 }))).find((c) => c.origin === "model" && c.runId !== undefined && setup.runIds.has(c.runId) && isInstructions(c))
    let turnsUsed = 1
    let pending = await findNow()
    while (pending === undefined && turnsUsed < cfg.budgets.setupTurns) {
      // [model] reply to the Agent's questions with the scripted persona; once it is used up, ask for the proposal outright.
      const answer = PERSONA[turnsUsed - 1] ?? "That is everything I can think of. Please propose your instructions now."
      await setup.say(answer)
      turnsUsed += 1
      for (let attempt = 0; attempt < 6 && pending === undefined; attempt++) { pending = await findNow(); if (pending === undefined) await sleep(500) }
    }
    if (pending === undefined) fail(`[model] no pending instructions Change for the new Agent within ${cfg.budgets.setupTurns} interview turns`)
    const proposal = { change: pending!, turnsUsed }
    const item = proposal.change.items.find((i) => i.field === "instructions")!
    const fullText = item.text ?? item.after
    expect(isTool(proposal.change, "update_agent")).toBe(true)
    expect(proposal.change.state).toBe("pending")
    if (fullText.trim().length < 80) fail(`[model] the proposed instructions are trivial (${fullText.trim().length} characters)`)
    // Approve through the app path (digest from the Change as listed).
    const card = ok<ChangeView>(await call(CHANNELS.changesGet, { botId: "voxloom", changeId: proposal.change.changeId }))
    expect(card.affects).toBe("instructions")
    const approved = ok<{ status: string; change: ChangeView }>(await call(CHANNELS.changesDecide, { botId: "voxloom", changeId: card.changeId, decision: "approve", digest: card.digest }))
    expect(approved).toMatchObject({ status: "done", change: { state: "applied" } })
    await setup.settled(proposal.change.runId!) // the run goes on after the decision; the next message must not collide with it
    expect(await revisionOf(pilot.ref)).toBeGreaterThan(revisionCreated)
    // Setup mode ended for that conversation (best effort in the app; the design says so, so it is asserted).
    expect(ok<{ conversations: string[] }>(await call(CHANNELS.onboardingList)).conversations).not.toContain(setupId)
    console.log(`[integration-real-model] setup: ${proposal.turnsUsed} turn(s), proposed instructions ${fullText.length} characters (${spent()})`)

    // ---- 4a. Management by conversation: one direct, undoable change. ([model]: that the Agent calls update_agent with a name)
    step("4a", "rename by conversation")
    const originalName = (await agentsNow()).find((a) => a.ref === pilot.ref)!.name
    const newName = "Compass"
    const manage = converse(call, { botId: "voxloom", agent: target, conversation: "real-model-manage", turnMs: cfg.budgets.turnMs, scrub: secret, onTurn: (turn, index) => turnLine("manage", turn, index) })
    current = manage
    const renamed = await until(manage, [`Please rename yourself to "${newName}". Do it now with your tools.`, `Yes, go ahead and rename yourself to "${newName}" now.`], cfg.budgets.stepTurns,
      (change) => isTool(change, "update_agent") && change.agent?.agentId === pilot.agentId && change.items.some((i) => i.field === "name"), ["applied", "pending"])
    if (renamed === null) fail(`[model] no applied update_agent Change renaming the Agent within ${cfg.budgets.stepTurns} turns`)
    if (renamed!.change.state !== "applied" || renamed!.change.tier !== "direct") fail(`[model] the rename Change is ${renamed!.change.state}/${renamed!.change.tier}, expected an applied direct Change`)
    const receipt = ok<ChangeView>(await call(CHANNELS.changesGet, { botId: "voxloom", changeId: renamed!.change.changeId }))
    // The steps of that run, on a server that reports them (`activity`): the tool call the rename was made with is on its timeline, paired with its
    // outcome. A server without the capability is not asked.
    const reportsSteps = ok<Array<{ capabilities: { activity: boolean } | null }>>(await call(CHANNELS.botsList))[0]?.capabilities?.activity === true
    if (reportsSteps && renamed!.change.runId !== undefined) {
      const activity = ok<RunActivityView>(await call(CHANNELS.runsActivity, { botId: "voxloom", runId: renamed!.change.runId }))
      const tools = activity.items.flatMap((item) => (item.kind === "tool" ? [item] : []))
      step("4a", `the run's steps: ${activity.items.map((item) => (item.kind === "tool" ? `${item.phase} ${item.name.replace(/_[0-9a-f]{12}$/u, "")}` : item.kind)).join(", ")}`)
      if (!tools.some((item) => item.phase === "called" && item.input !== undefined)) fail("the run's steps list no tool call with its input")
      if (!tools.some((item) => item.phase === "completed")) fail("the run's steps list no tool outcome")
      if (secret(JSON.stringify(activity)) !== JSON.stringify(activity)) fail("the run's steps carry the key")
      expect(activity.agentCalls).toEqual([])
    }
    expect(receipt).toMatchObject({ state: "applied", undoable: true })
    expect((await agentsNow()).find((a) => a.ref === pilot.ref)!.name).toBe(newName)
    const undone = ok<{ status: string; change: ChangeView }>(await call(CHANNELS.changesUndo, { botId: "voxloom", changeId: receipt.changeId }))
    expect(undone.status).toBe("done")
    expect((await agentsNow()).find((a) => a.ref === pilot.ref)!.name).toBe(originalName)

    // ---- 4b. A confirm-tier action: delete a disabled throwaway Agent; it must wait for the owner. ([model] that it calls delete_agent; the rest is the server's)
    step("4b", "delete (confirm tier) by conversation")
    const throwaway = ok<NewAgentOutcome>(await call(CHANNELS.agentsCreate, { botId: "voxloom", submission: "7e57c0de-0000-4000-8000-000000000002", name: "Disposable Zebra", purpose: "Nothing; deleted by the test", skills: [] }))
    if (throwaway.status !== "done") fail(`creating the throwaway Agent ended as ${throwaway.status}`)
    if (throwaway.status !== "done") return
    const doomed = throwaway.agent
    const live = (await agentsNow()).find((a) => a.ref === doomed.ref)!
    const disabled = await door<{ change: ChangeInfo }>((b) => b.createChange({ tool: "update_agent", args: { ref: doomed.ref, expectedRevision: live.revision, enabled: false } }))
    expect(disabled.change.state).toBe("applied")
    expect((await agentsNow()).find((a) => a.ref === doomed.ref)!.enabled).toBe(false)
    const removal = await until(manage, [`Please delete the Agent named "${doomed.name}". It is disabled and I do not need it. Use your tools.`, `Yes, I want "${doomed.name}" deleted; propose the deletion.`], cfg.budgets.stepTurns,
      (change) => isTool(change, "delete_agent") && change.agent?.agentId === doomed.agentId, ["pending", "applied"])
    if (removal === null) fail(`[model] no delete_agent Change for "${doomed.name}" within ${cfg.budgets.stepTurns} turns`)
    expect(removal!.change.state).toBe("pending") // deterministic: a confirm-tier Change is never applied without approval
    expect(removal!.change.tier).toBe("confirm")
    expect((await agentsNow()).some((a) => a.ref === doomed.ref)).toBe(true)
    const rejected = ok<{ status: string; change: ChangeView }>(await call(CHANNELS.changesDecide, { botId: "voxloom", changeId: removal!.change.changeId, decision: "reject", digest: removal!.change.digest }))
    expect(rejected).toMatchObject({ status: "done", change: { state: "rejected" } })
    await manage.settled(removal!.change.runId!)
    expect((await agentsNow()).some((a) => a.ref === doomed.ref)).toBe(true)

    // ---- 5. search + invoke: add_model_provider is reachable only that way in chat; it must end as a pending Change with a secret field. ([model])
    step("5", "add_model_provider through search/invoke")
    const search = converse(call, { botId: "voxloom", agent: target, conversation: "real-model-search", turnMs: cfg.budgets.turnMs, scrub: secret, onTurn: (turn, index) => turnLine("search", turn, index) })
    current = search
    const second = "backup-provider"
    const asks = [
      `Please add a second model provider with these details: providerId "${second}", label "Backup", baseUrl "https://backup.example.invalid/v1", apiFormat "openai", models ["backup-1"]. Search your tools for the right one and use it. Do NOT ask me for the API key and do not put one anywhere: I will type it myself when I approve.`,
      `Yes, please add that second model provider now: providerId "${second}", label "Backup", baseUrl "https://backup.example.invalid/v1", apiFormat "openai", models ["backup-1"]. Search for the right tool and call it. No API key from you: the app asks me for it when I approve.`,
    ]
    const provider = await until(search, asks, cfg.budgets.stepTurns, (change) => isTool(change, "add_model_provider") && change.fields.length > 0, ["pending"])
    if (provider === null) fail(`[model] no pending Change with an owner field for add_model_provider within ${cfg.budgets.stepTurns} turns (if the Agent asked for the key or put one in the arguments, VoxLoom refuses with secret_detected)`)
    expect(provider!.change.fields.some((f) => f.secret)).toBe(true)
    expect(ok<{ status: string; change: ChangeView }>(await call(CHANNELS.changesDecide, { botId: "voxloom", changeId: provider!.change.changeId, decision: "reject", digest: provider!.change.digest })).change.state).toBe("rejected")
    await search.settled(provider!.change.runId!)
    step("done", `all steps passed in ${spent()}`)
  } catch (error) {
    throw scrubbedError(error, KEY)
  } finally {
    await core.stop()
    capture.uninstall()
  }

  // ---- The key leaked nowhere: not in any captured output, not in what the core logged, not in any file but VoxLoom's own provisions store.
  expect(capture.text.includes(KEY)).toBe(false)
  expect(logged.some((line) => line.includes(KEY))).toBe(false)
  expect(filesContaining(dir, KEY, allowedKeyFile)).toEqual([])
  expect(checkAllowedKeyFiles(dir)).toContain("d/provisions.json")
}
