// Opt-in REAL QCA acceptance against the live Forward API, using scratch resources only.
//
// Run:  VOXLOOM_QCA_PAT=<token> [VOXLOOM_QCA_REGION=global|cn] bun scripts/qca-real-acceptance.ts
//
// Without a token the script prints an explicit SKIP and exits 0 — it never fabricates a pass.
// With a token it creates a clearly-named scratch Template + Session, then exercises the same
// gateway the desktop uses (QcaShellService over real fetch): create/read-back, send/stream,
// history restart, idempotent retry, active-turn 409, cancel/reuse, allow/deny and SSE
// interruption + cursor recovery. Every check reports what actually happened; a scenario the
// live service did not surface is reported as not-exercised, never as a fake success.
//
// The logic is exported so tests/qca-real-acceptance.test.ts can drive it against a captured,
// deterministic Forward backend and prove the assertions are real.
import { AgentApiError } from "../vendor/voxloom-agent-client/src/index.ts"
import { QcaShellService } from "../src/main/qca-shell.ts"
import { memorySettingsIo, type SettingsIo } from "../src/main/settings.ts"
import type { QcaEvent, QcaRegion } from "../src/qca-ui/model.ts"

export interface AcceptanceConfig { pat: string; region: QcaRegion; endpoint: string }

/** Reads the opt-in environment. Returns null when no token is present (the caller skips). */
export function acceptanceConfig(env: Readonly<Record<string, string | undefined>>): AcceptanceConfig | null {
  const pat = env.VOXLOOM_QCA_PAT?.trim()
  if (!pat) return null
  const region: QcaRegion = env.VOXLOOM_QCA_REGION === "cn" ? "cn" : "global"
  const endpoint = region === "cn" ? "https://api.qoder.com.cn/api/v1/cloud" : "https://api.qoder.com/api/v1/cloud"
  return { pat, region, endpoint }
}

export interface AcceptanceCheck { name: string; ok: boolean; detail?: string }

export interface AcceptanceDeps {
  shell: QcaShellService
  region: QcaRegion
  log?: (line: string) => void
  /** Bounded wait for a live turn to surface an event (ms). */
  waitMs?: number
  sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** A collected, deduplicated event log for one attached session. */
class EventLog {
  readonly events: QcaEvent[] = []
  readonly seen = new Set<string>()
  push = (event: QcaEvent): void => {
    if (this.seen.has(event.id)) return
    this.seen.add(event.id)
    this.events.push(event)
  }
  find(pred: (event: QcaEvent) => boolean): QcaEvent | undefined { return this.events.find(pred) }
  count(pred: (event: QcaEvent) => boolean): number { return this.events.filter(pred).length }
}

async function waitFor(log: EventLog, pred: (event: QcaEvent) => boolean, ms: number, sleep: (ms: number) => Promise<void>, from = 0): Promise<QcaEvent | undefined> {
  const deadline = Date.now() + ms
  for (;;) {
    const found = log.events.slice(from).find(pred)
    if (found !== undefined) return found
    if (Date.now() > deadline) return undefined
    await sleep(50)
  }
}

const isIdle = (reason: string) => (event: QcaEvent): boolean => event.type === "session.status_idle" && event.stopReason === reason
const submission = (label: string): string => `accept-${label}-${Math.random().toString(36).slice(2, 10)}`

/** Runs the whole acceptance against one gateway. Returns one check per scenario; nothing is fabricated. */
export async function runAcceptance(deps: AcceptanceDeps): Promise<AcceptanceCheck[]> {
  const { shell, region } = deps
  const log = deps.log ?? (() => undefined)
  const waitMs = deps.waitMs ?? 60_000
  const sleep = deps.sleep ?? defaultSleep
  const checks: AcceptanceCheck[] = []
  const record = (name: string, ok: boolean, detail?: string): void => {
    checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) })
    log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== undefined ? `: ${detail}` : ""}`)
  }

  // Attach anchored at the current durable cursor so history-first replays nothing
  // old: only events produced after this point reach the log.
  const attachAt = async (sessionId: string, log: EventLog): Promise<() => void> => {
    const prior = await shell.history({ sessionId })
    const off = shell.attach(sessionId, prior.lastEventId, log.push)
    await sleep(30) // let the tail open before the next send so no frame falls in the startup gap
    return off
  }

  // ---- create / read-back ---------------------------------------------------
  const catalog = await shell.catalog({ region })
  const identity = catalog.identities[0]
  const environment = catalog.environments[0]
  if (identity === undefined || environment === undefined) {
    record("catalog lists an identity and an environment", false, "the account has no enabled identity/environment")
    return checks
  }
  const scratchName = `flybots-acceptance-${Date.now().toString(36)}`
  const bot = await shell.createBot({ region, name: scratchName, purpose: "Scratch bot for Flybots acceptance; safe to delete.", identityId: identity.id, environmentId: environment.id, submission: submission("bot") })
  const readBack = await shell.catalog({ region })
  record("create/read-back: scratch bot is listed after creation", readBack.bots.some((candidate) => candidate.templateId === bot.templateId), bot.templateId)

  // ---- send / stream --------------------------------------------------------
  const session = await shell.createSession({ botId: bot.id, title: "Acceptance", submission: submission("session") })
  const stream = new EventLog()
  let detach = shell.attach(session.id, undefined, stream.push)
  await sleep(30) // let the tail open before the first send
  const helloText = "Reply with a short greeting."
  await shell.send({ sessionId: session.id, text: helloText, submission: submission("hello") })
  const helloUser = await waitFor(stream, (event) => event.type === "user.message" && event.text === helloText, waitMs, sleep)
  const helloAgent = await waitFor(stream, (event) => event.type === "agent.message" && (event.text ?? "") !== "", waitMs, sleep)
  const helloIdle = await waitFor(stream, isIdle("end_turn"), waitMs, sleep)
  record("send/stream: user echo, agent reply and end_turn arrive", helloUser !== undefined && helloAgent !== undefined && helloIdle !== undefined,
    helloAgent?.text?.slice(0, 60))

  // ---- history restart ------------------------------------------------------
  detach()
  const restarted = await shell.history({ sessionId: session.id })
  const ids = restarted.events.map((event) => event.id)
  const unique = new Set(ids).size === ids.length
  record("history restart: full history replays without duplicate ids", unique && restarted.events.some((event) => event.type === "agent.message"), `${restarted.events.length} events`)

  // ---- idempotent retry -----------------------------------------------------
  // Re-send the SAME body under the SAME submission key: Forward must not create a second turn.
  const retryKey = submission("retry")
  const retryText = "An idempotent message."
  const stream2 = new EventLog()
  detach = await attachAt(session.id, stream2)
  await shell.send({ sessionId: session.id, text: retryText, submission: retryKey })
  await waitFor(stream2, isIdle("end_turn"), waitMs, sleep)
  await shell.send({ sessionId: session.id, text: retryText, submission: retryKey })
  await sleep(200)
  const retryHistory = await shell.history({ sessionId: session.id })
  const retryCount = retryHistory.events.filter((event) => event.type === "user.message" && event.text === retryText).length
  record("idempotent retry: same body+key yields exactly one user message", retryCount === 1, `count=${retryCount}`)
  detach()

  // ---- active-turn 409, then cancel / reuse ---------------------------------
  const stream3 = new EventLog()
  detach = await attachAt(session.id, stream3)
  await shell.send({ sessionId: session.id, text: "Think for a little while before answering.", submission: submission("long") })
  let conflict: unknown
  try {
    await shell.send({ sessionId: session.id, text: "A second message while busy.", submission: submission("conflict") })
  } catch (error) { conflict = error }
  const is409 = conflict instanceof AgentApiError && conflict.code === "turn_active"
  record("active-turn conflict: a second send is refused with turn_active", is409, conflict instanceof AgentApiError ? conflict.code : "no conflict surfaced")
  const cancelled = await shell.cancel({ sessionId: session.id, submission: submission("cancel") })
  const cancelIdle = await waitFor(stream3, (event) => event.type === "session.status_idle" && (event.stopReason === "cancelled" || event.stopReason === "interrupted"), waitMs, sleep)
  record("cancel: the active turn ends cancelled", cancelled.outcome === "cancelled" || cancelled.status === "canceling" || cancelIdle !== undefined, cancelled.status)
  // reuse the same session after cancellation
  const reuseText = "After the cancel, reply again."
  await shell.send({ sessionId: session.id, text: reuseText, submission: submission("reuse") })
  const reuseIdle = await waitFor(stream3, isIdle("end_turn"), waitMs, sleep)
  record("reuse: the same session accepts a new turn after cancel", reuseIdle !== undefined)
  detach()

  // ---- allow / deny ---------------------------------------------------------
  const stream4 = new EventLog()
  detach = await attachAt(session.id, stream4)
  await shell.send({ sessionId: session.id, text: "Use a tool that needs my confirmation, then continue.", submission: submission("tool-allow") })
  const toolUse = await waitFor(stream4, (event) => event.tool !== undefined && event.tool.status === "waiting", waitMs, sleep)
  if (toolUse?.tool === undefined) {
    record("allow/deny: a tool confirmation surfaced", false, "the live bot did not request a confirmable tool; not exercised")
  } else {
    await shell.confirm({ sessionId: session.id, toolUseId: toolUse.tool.toolUseId, decision: "allow", submission: submission("allow") })
    const allowedIdle = await waitFor(stream4, isIdle("end_turn"), waitMs, sleep)
    record("allow: confirming allow completes the turn", allowedIdle !== undefined)
    await shell.send({ sessionId: session.id, text: "Use another confirmable tool.", submission: submission("tool-deny") })
    const toolUse2 = await waitFor(stream4, (event) => event.tool !== undefined && event.tool.status === "waiting" && event.id !== toolUse.id, waitMs, sleep)
    if (toolUse2?.tool === undefined) {
      record("deny: a second confirmation surfaced", false, "not exercised")
    } else {
      await shell.confirm({ sessionId: session.id, toolUseId: toolUse2.tool.toolUseId, decision: "deny", submission: submission("deny") })
      const denied = await waitFor(stream4, (event) => event.type === "user.tool_confirmation" && event.tool?.status === "failed", waitMs, sleep)
      record("deny: confirming deny resolves the step as failed", denied !== undefined)
    }
  }
  detach()

  // ---- SSE interruption + cursor recovery -----------------------------------
  const stream5 = new EventLog()
  detach = await attachAt(session.id, stream5)
  const recoverText = "A message whose stream we interrupt."
  await shell.send({ sessionId: session.id, text: recoverText, submission: submission("recover") })
  await waitFor(stream5, (event) => event.type === "user.message" && event.text === recoverText, waitMs, sleep)
  // Interrupt the live tail, then re-attach from the durable cursor: recovery must not duplicate.
  detach()
  const cursor = stream5.events.at(-1)?.id
  const stream6 = new EventLog()
  detach = shell.attach(session.id, cursor, stream6.push)
  const recoverIdle = await waitFor(stream6, isIdle("end_turn"), waitMs, sleep)
  const recoverHistory = await shell.history({ sessionId: session.id })
  const recoverIds = recoverHistory.events.map((event) => event.id)
  record("SSE interruption/cursor recovery: re-attach completes without duplicates",
    recoverIdle !== undefined && new Set(recoverIds).size === recoverIds.length, `${recoverHistory.events.length} events`)
  detach()

  return checks
}

/** Builds a real-fetch gateway for the live run. The PAT stays in this process; it never crosses IPC. */
export function liveShell(config: AcceptanceConfig, io?: SettingsIo): QcaShellService {
  return new QcaShellService({
    env: { VOXLOOM_QCA_PAT: config.pat, VOXLOOM_QCA_ENDPOINT: config.endpoint },
    io: io ?? memorySettingsIo(),
  })
}

if (import.meta.main) {
  const config = acceptanceConfig(process.env)
  if (config === null) {
    console.log("SKIP: real QCA acceptance is opt-in. Set VOXLOOM_QCA_PAT (and optionally VOXLOOM_QCA_REGION=global|cn) to run it against the live Forward API.")
    process.exit(0)
  }
  console.log(`Running real QCA acceptance against the ${config.region} region with scratch resources only.`)
  const shell = liveShell(config)
  try {
    const checks = await runAcceptance({ shell, region: config.region, log: (line) => console.log(line) })
    const failed = checks.filter((check) => !check.ok)
    shell.dispose()
    if (failed.length > 0) { console.error(`\n${failed.length} acceptance check(s) failed`); process.exit(1) }
    console.log("\nreal QCA acceptance passed")
  } catch (error) {
    shell.dispose()
    console.error("real QCA acceptance could not run:", error instanceof Error ? error.message : error)
    process.exit(1)
  }
}