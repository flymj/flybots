// Helpers of tests/integration-real-model.test.ts: the opt-in environment, secret hygiene (scrubbing and a leak scan of what the test
// wrote) and a small driver for conversations with a Agent through the app's own main-process handlers. Nothing here knows a key
// except the scrubber and the scan, which are given it by the test and never print it.
import { lstatSync, readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { RunSink } from "../src/main/runs.ts"
import type { Result, RunStartView, RunStreamMessage, RunViewModel } from "../src/shared/model.ts"
import { sleep } from "./helpers.ts"

// ---------------------------------------------------------------- environment

export const REQUIRED_ENV = ["FLYBOTS_REAL_MODEL_BASE_URL", "FLYBOTS_REAL_MODEL_API_KEY", "FLYBOTS_REAL_MODEL_ID"] as const

export interface RealModelConfig {
  baseUrl: string
  apiKey: string
  modelId: string
  providerId: string
  label: string
  /** Bounded waits and turn budgets; each overridable by an environment variable (see the test's header). */
  budgets: { readyMs: number; turnMs: number; setupTurns: number; stepTurns: number; totalMs: number }
}

/** Which required variables are missing or empty (names only). */
export function missingEnv(env: Record<string, string | undefined>): string[] {
  return REQUIRED_ENV.filter((name) => (env[name] ?? "").trim() === "")
}

const number = (env: Record<string, string | undefined>, name: string, fallback: number): number => {
  const value = Number(env[name])
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

/** Call only when `missingEnv` is empty. */
export function readConfig(env: Record<string, string | undefined>): RealModelConfig {
  return {
    baseUrl: env.FLYBOTS_REAL_MODEL_BASE_URL!.trim(),
    apiKey: env.FLYBOTS_REAL_MODEL_API_KEY!.trim(),
    modelId: env.FLYBOTS_REAL_MODEL_ID!.trim(),
    providerId: (env.FLYBOTS_REAL_MODEL_PROVIDER_ID ?? "").trim() || "real-model",
    label: (env.FLYBOTS_REAL_MODEL_LABEL ?? "").trim() || "Real model (Flybots test)",
    budgets: {
      readyMs: number(env, "FLYBOTS_REAL_MODEL_READY_MS", 60_000),
      turnMs: number(env, "FLYBOTS_REAL_MODEL_TURN_MS", 90_000),
      setupTurns: number(env, "FLYBOTS_REAL_MODEL_SETUP_TURNS", 12),
      stepTurns: number(env, "FLYBOTS_REAL_MODEL_STEP_TURNS", 4),
      totalMs: number(env, "FLYBOTS_REAL_MODEL_TOTAL_MS", 600_000),
    },
  }
}

// ---------------------------------------------------------------- secret hygiene

/** Replaces every occurrence of `secret` (and its trimmed form) in `text`. */
export function scrubSecret(text: string, secret: string): string {
  return secret === "" ? text : text.split(secret).join("[key]")
}

/** The same error with the secret removed from its message and stack: a failure must never print the key. */
export function scrubbedError(error: unknown, secret: string): Error {
  const source = error instanceof Error ? error : new Error(String(error))
  const clean = new Error(scrubSecret(source.message, secret))
  clean.name = source.name
  if (source.stack !== undefined) clean.stack = scrubSecret(source.stack, secret)
  return clean
}

/** Records everything written to stdout and stderr (console included) while installed; output still passes through. */
export class OutputCapture {
  readonly chunks: string[] = []
  #restore: Array<() => void> = []
  install(): void {
    for (const stream of [process.stdout, process.stderr]) {
      const original = stream.write.bind(stream)
      stream.write = ((chunk: unknown, ...rest: unknown[]) => { this.chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8")); return (original as (...args: unknown[]) => boolean)(chunk, ...rest) }) as typeof stream.write
      this.#restore.push(() => { stream.write = original as typeof stream.write })
    }
  }
  uninstall(): void { for (const undo of this.#restore.splice(0)) undo() }
  get text(): string { return this.chunks.join("") }
}

/**
 * Relative paths of the regular files under `root` that contain `secret`, except those `allowed` accepts. Binary files count too (a key in
 * a database page is a key on disk). Symbolic links (VoxLoom's node_modules) are not followed. Paths only: the value is never returned.
 */
export function filesContaining(root: string, secret: string, allowed: (relativePath: string) => boolean = () => false): string[] {
  const needle = Buffer.from(secret)
  const hits: string[] = []
  const walk = (path: string): void => {
    let stat
    try { stat = lstatSync(path) } catch { return }
    if (stat.isSymbolicLink()) return
    if (stat.isDirectory()) { for (const name of readdirSync(path)) walk(join(path, name)); return }
    if (!stat.isFile()) return
    const rel = relative(root, path)
    if (allowed(rel)) return
    try { if (readFileSync(path).includes(needle)) hits.push(rel) } catch { /* unreadable: nothing to say */ }
  }
  walk(root)
  return hits
}

// ---------------------------------------------------------------- conversations

export const clip = (text: string | null | undefined, max = 300): string => {
  const value = (text ?? "").replace(/\s+/gu, " ").trim()
  return value.length > max ? `${value.slice(0, max)}…` : value
}

export interface Turn { runId: string; run: RunViewModel; eventKinds: string[]; /** The terminal event's code and reason code (server words, no content), when the stream carried one. */ terminal?: string }

export interface Conversation {
  /** Sends `input` as a new run of the conversation (or, when the last run waits for input, as its reply) and waits for the run to settle. */
  say(input: string): Promise<Turn>
  readonly runIds: Set<string>
  /** Waits (bounded) until a run of this conversation is terminal: after the owner decides a Change the run goes on, and the next message must not collide with it. */
  settled(runId: string): Promise<void>
  readonly turns: Turn[]
  /** What was observed, for a failure message: status, the last event kinds and the Agent's last answer (300 characters). Never the key. */
  observed(): string
}

type Call = (channel: any, payload?: unknown, sink?: RunSink) => Promise<unknown>

const SETTLED = (status: string): boolean => status === "completed" || status === "failed" || status === "cancelled" || status === "waiting_for_input" || status === "waiting_for_approval"

/**
 * One conversation with one Agent, driven the way the chat window drives it: `runs.start` (with the conversation id and the management
 * switch), `runs.attach` for the stream, `runs.reply` when the server is waiting for input. The page's setup-mode switch is set by the test
 * through `onboardingSet` before the first turn; the main process attaches the note, not this driver.
 */
export function converse(call: Call, options: { botId: string; agent: { ownerAccountId: string; agentId: string }; conversation: string; management: boolean; turnMs: number; scrub: (text: string) => string; onTurn?: (turn: Turn, index: number) => void }): Conversation {
  const turns: Turn[] = []
  const runIds = new Set<string>()
  const value = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }
  const streams = new Map<string, RunStreamMessage[]>()
  const say = async (input: string): Promise<Turn> => {
    const last = turns.at(-1)
    let runId: string
    let after = -1
    if (last !== undefined && last.run.status === "waiting_for_input") {
      runId = last.runId
      after = last.run.revision
      value(await call(CHANNELS.runsReply, { botId: options.botId, runId, expectedRevision: last.run.revision, message: input }))
    } else {
      const started = value<RunStartView>(await call(CHANNELS.runsStart, { botId: options.botId, agent: options.agent, input, conversation: options.conversation, management: options.management }))
      runId = started.runId
      runIds.add(runId)
      const messages: RunStreamMessage[] = []
      streams.set(runId, messages)
      const sink: RunSink = { send: (_channel, message) => { messages.push(message); return true } }
      await call(CHANNELS.runsAttach, { botId: options.botId, runId }, sink)
    }
    const messages = streams.get(runId) ?? []
    // The stream ends with the run; a run that waits for input keeps it open, so settle on the run view as well. After a reply the view
    // must have moved past the revision that was waiting.
    const deadline = Date.now() + options.turnMs
    for (;;) {
      const end = messages.find((message): message is Extract<RunStreamMessage, { type: "end" }> => message.type === "end")
      const current = end?.run ?? value<RunViewModel>(await call(CHANNELS.runsGet, { botId: options.botId, runId }))
      if (SETTLED(current.status) && current.revision > after) {
        const turn: Turn = { runId, run: current, eventKinds: kinds(messages), ...terminalOf(messages) }
        turns.push(turn)
        options.onTurn?.(turn, turns.length)
        return turn
      }
      if (Date.now() > deadline) {
        const timedOut: Turn = { runId, run: current, eventKinds: kinds(messages), ...terminalOf(messages) }
        turns.push(timedOut)
        throw new Error(`the run did not settle within ${options.turnMs} ms. ${describe(timedOut)}`)
      }
      await sleep(500)
    }
  }
  const kinds = (messages: RunStreamMessage[]): string[] => messages.flatMap((message) => (message.type === "event" ? [message.event.event.kind] : [`end${message.error === null ? "" : ":error"}`]))
  const terminalOf = (messages: RunStreamMessage[]): { terminal?: string } => {
    for (const message of messages) if (message.type === "event" && message.event.event.kind === "terminal") { const e = message.event.event as { code?: string; reasonCode?: string }; return { terminal: `${e.code ?? "?"}${e.reasonCode === undefined ? "" : `/${e.reasonCode}`}` } }
    for (const message of messages) if (message.type === "end" && message.error !== null) return { terminal: `stream error ${message.error.code}: ${clip(message.error.message, 120)}` }
    return {}
  }
  const describe = (turn: Turn): string => options.scrub(`run status=${turn.run.status}${turn.terminal === undefined ? "" : ` (${turn.terminal})`}; last events=[${turn.eventKinds.slice(-8).join(", ")}]; Agent's last answer=${JSON.stringify(clip(turn.run.resultText ?? turn.run.question))}`)
  const settled = async (runId: string): Promise<void> => {
    const deadline = Date.now() + options.turnMs
    for (;;) {
      const status = value<RunViewModel>(await call(CHANNELS.runsGet, { botId: options.botId, runId })).status
      if (status === "completed" || status === "failed" || status === "cancelled") return
      if (Date.now() > deadline) throw new Error(`run ${runId} did not finish after the Change was decided (status ${status}) within ${options.turnMs} ms`)
      await sleep(500)
    }
  }
  return { say, settled, runIds, turns, observed: () => (turns.length === 0 ? "no turn was run" : `after ${turns.length} turn(s): ${describe(turns.at(-1)!)}`) }
}
