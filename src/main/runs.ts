// Live run streams. Starting a run (or attaching to an existing one) opens the backend's `events()` iterator here,
// in the main process, and forwards every LoggedRunEvent unchanged to the renderer on the run's own channel, followed
// by one `end` message (the final run view, or `{code, message}` if the stream broke).
//
// Rules:
//  - one stream per run id; a second subscriber joins the live one and first gets a replay of what it missed. The
//    replay comes from a bounded in-memory log; a run that outgrew the bound gives the late subscriber a stream of its
//    own, replayed from the server's log (`events()` from the start), so memory stays bounded either way;
//  - a stream nobody listens to stops: when the last sink is gone, or when nobody attached within a grace period
//    after `start()`;
//  - the renderer is untrusted and may vanish: a sink whose `send` reports false is dropped, and the stream with it.
import type { AgentBackend, AgentRef, LoggedRunEvent, RunContextItem, RunFile, RunFileRef, RunImage, RunView } from "../../vendor/voxloom-agent-client/src/index.ts"
import { runChannel } from "../shared/ipc.ts"
import type { IpcError, RunStreamMessage, RunViewModel } from "../shared/model.ts"
import { standingViewOf } from "../shared/model.ts"
import type { BackendRegistry } from "./backends.ts"
import { changeAgentOf, toIpcError, toRunView } from "./project.ts"

/**
 * Adds the standing-approval scope (design D5) to a projected run view, from the server's own records: only where the
 * server wrote `standingEligible`/`standingScope` and the class is not destructive. The projection whitelist stays as it is.
 */
export function withStanding(view: RunViewModel, run: RunView): RunViewModel {
  const agent = typeof run.agent?.ownerAccountId === "string" && typeof run.agent?.agentId === "string" ? { ownerAccountId: run.agent.ownerAccountId, agentId: run.agent.agentId } : null
  const rawApprovals = new Map<string, Record<string, unknown>>()
  for (const list of [run.approvals, run.selfApprovals, run.mcpApprovals]) for (const item of list ?? []) rawApprovals.set(item.approvalId, item)
  const rawChanges = new Map((run.changes ?? []).map((change) => [change.changeId, change]))
  return {
    ...view,
    approvals: view.approvals.map((item) => { const raw = rawApprovals.get(item.approvalId); return raw === undefined ? item : { ...item, ...standingViewOf(raw, agent) } }),
    changes: view.changes.map((item) => { const raw = rawChanges.get(item.changeId); return raw === undefined ? item : { ...item, ...standingViewOf(raw as unknown as Record<string, unknown>, changeAgentOf(raw)) } }),
  }
}

export interface RunSink {
  /** Delivers a message on a channel; false when the receiver is gone. */
  send(channel: string, message: RunStreamMessage): boolean
}

export interface RunsOptions {
  /** Events kept per live run for late subscribers. */
  maxRetainedEvents?: number
  /** After `start()`, how long the stream waits for the first subscriber. */
  attachGraceMs?: number
  /** After a cancel, how long the stream may stay open before it is aborted. */
  cancelGraceMs?: number
}

class LiveStream {
  readonly sinks = new Set<RunSink>()
  readonly abort = new AbortController()
  /** Null once the log outgrew its bound. */
  log: LoggedRunEvent[] | null = []
  ended: RunStreamMessage | null = null
  rawEnded: RunView | null = null
  graceTimer: ReturnType<typeof setTimeout> | null = null
  cancelTimer: ReturnType<typeof setTimeout> | null = null
  constructor(readonly botId: string, readonly runId: string, readonly shared: boolean) {}
}

export class Runs {
  readonly #registry: BackendRegistry
  readonly #maxRetained: number
  readonly #attachGraceMs: number
  readonly #cancelGraceMs: number
  readonly #shared = new Map<string, LiveStream>()
  readonly #all = new Set<LiveStream>()
  /** Optional per-window enrichment (e.g. minting window-scoped artifact handles on final run views). */
  enrichForSink?: (sink: RunSink, botId: string, view: RunViewModel, raw: RunView) => RunViewModel

  /** Runs before each start, with the conversation it belongs to; a refusal stops the start. */
  beforeStart?: (botId: string, conversation: string) => Promise<void>

  /** A turn started, or the stream of one ended (with the Agent for the former only). */
  onStarted?: (botId: string, agent: AgentRef) => void
  onEnded?: (botId: string) => void

  constructor(registry: BackendRegistry, options: RunsOptions = {}) {
    this.#registry = registry
    this.#maxRetained = options.maxRetainedEvents ?? 20_000
    this.#attachGraceMs = options.attachGraceMs ?? 15_000
    this.#cancelGraceMs = options.cancelGraceMs ?? 10_000
  }

  /** Number of streams currently open (tests, and a guard against leaks). */
  get open(): number { return this.#all.size }

  /** Starts a run and begins streaming it. Nothing is sent until a subscriber attaches. */
  async start(botId: string, input: { agent: AgentRef; input: string; conversation: string; context?: RunContextItem[]; images?: RunImage[]; files?: RunFile[]; fileRefs?: RunFileRef[] }): Promise<RunViewModel> {
    await this.beforeStart?.(botId, input.conversation)
    const run = await this.#registry.call(botId, (backend) => backend.startRun({ ...input, idempotencyKey: crypto.randomUUID() }))
    this.onStarted?.(botId, input.agent)
    const stream = this.#open(botId, run.taskId, true)
    stream.graceTimer = setTimeout(() => { if (stream.sinks.size === 0) this.#close(stream) }, this.#attachGraceMs)
    return await this.#view(botId, run)
  }

  /** Subscribes a sink to a run: live if it is running, otherwise a replay from the server's log that ends at once. */
  attach(botId: string, runId: string, sink: RunSink): void {
    let stream = this.#shared.get(runId)
    if (stream !== undefined && stream.botId === botId && stream.log !== null && stream.ended === null) {
      this.#join(stream, sink)
      return
    }
    if (stream !== undefined && stream.botId === botId && stream.ended?.type === "end" && stream.ended.error === null && stream.log !== null) {
      // Finished cleanly moments ago and still retained: replay from memory rather than asking the server again.
      this.#replay(stream, sink)
      return
    }
    // No live stream, or one that outgrew its log: this subscriber gets its own, replayed by the backend from seq 0.
    stream = this.#open(botId, runId, stream === undefined)
    this.#join(stream, sink)
  }

  /** Asks the backend to cancel. The stream normally ends by itself with the terminal event; it is aborted if it does not. */
  async cancel(botId: string, runId: string): Promise<RunViewModel> {
    const run = await this.#registry.call(botId, (backend) => backend.cancel(runId))
    for (const stream of this.#all) {
      if (stream.runId !== runId || stream.cancelTimer !== null) continue
      stream.cancelTimer = setTimeout(() => this.#close(stream), this.#cancelGraceMs)
    }
    return await this.#view(botId, run)
  }

  /** The renderer behind `sink` is gone (window closed, reloaded): drop it everywhere, stop streams nobody watches. */
  detach(sink: RunSink): void {
    for (const stream of [...this.#all]) {
      if (stream.sinks.delete(sink) && stream.sinks.size === 0 && stream.graceTimer === null) this.#close(stream)
    }
  }

  /** A bot was removed: stop its streams. */
  stopBot(botId: string): void { for (const stream of [...this.#all]) if (stream.botId === botId) this.#close(stream) }

  /** App quit: abort everything. */
  stopAll(): void { for (const stream of [...this.#all]) this.#close(stream) }

  // ------------------------------------------------------------ internals

  #open(botId: string, runId: string, shared: boolean): LiveStream {
    const stream = new LiveStream(botId, runId, shared)
    this.#all.add(stream)
    if (shared) this.#shared.set(runId, stream)
    void this.#pump(stream)
    return stream
  }

  #join(stream: LiveStream, sink: RunSink): void {
    if (stream.graceTimer !== null) { clearTimeout(stream.graceTimer); stream.graceTimer = null }
    // A replay and the registration happen in the same tick, so no event can fall between them.
    if (!this.#replay(stream, sink)) return
    if (stream.ended === null) stream.sinks.add(sink)
  }

  #messageFor(stream: LiveStream, sink: RunSink, message: RunStreamMessage): RunStreamMessage {
    if (message.type === "end" && message.run !== null && stream.rawEnded !== null && this.enrichForSink !== undefined) {
      return { ...message, run: this.enrichForSink(sink, stream.botId, message.run, stream.rawEnded) }
    }
    return message
  }

  /** Sends what the stream has logged so far (and its end, if over). False when the sink is gone. */
  #replay(stream: LiveStream, sink: RunSink): boolean {
    const channel = runChannel(stream.runId)
    for (const event of stream.log ?? []) {
      if (!sink.send(channel, { type: "event", event })) { stream.sinks.delete(sink); this.#closeIfUnwatched(stream); return false }
    }
    if (stream.ended !== null && !sink.send(channel, this.#messageFor(stream, sink, stream.ended))) return false
    return true
  }

  #closeIfUnwatched(stream: LiveStream): void {
    if (stream.sinks.size === 0 && stream.graceTimer === null && stream.ended === null) this.#close(stream)
  }

  #broadcast(stream: LiveStream, message: RunStreamMessage): void {
    const channel = runChannel(stream.runId)
    for (const sink of [...stream.sinks]) if (!sink.send(channel, this.#messageFor(stream, sink, message))) stream.sinks.delete(sink)
    if (stream.sinks.size === 0 && stream.graceTimer === null && message.type === "event") this.#close(stream)
  }

  async #pump(stream: LiveStream): Promise<void> {
    let end: RunStreamMessage
    try {
      for await (const logged of this.#registry.events(stream.botId, stream.runId, { signal: stream.abort.signal })) {
        if (stream.log !== null) {
          if (stream.log.length >= this.#maxRetained) stream.log = null
          else stream.log.push(logged)
        }
        this.#broadcast(stream, { type: "event", event: logged })
        if (stream.abort.signal.aborted) return
      }
      const final = await this.#finalView(stream)
      stream.rawEnded = final?.raw ?? null
      end = { type: "end", run: final?.view ?? null, error: null }
    } catch (error) {
      if (stream.abort.signal.aborted) return // stopped on purpose: nobody is waiting for an end message
      end = { type: "end", run: null, error: toIpcError(error) satisfies IpcError }
    }
    if (stream.abort.signal.aborted) return
    stream.ended = end
    this.onEnded?.(stream.botId)
    this.#broadcast(stream, end)
    this.#finish(stream)
  }

  async #finalView(stream: LiveStream): Promise<{ view: RunViewModel; raw: RunView } | null> {
    try {
      const raw = await this.#registry.call(stream.botId, (backend: AgentBackend) => backend.getRun(stream.runId))
      return { raw, view: await this.#view(stream.botId, raw) }
    } catch { return null }
  }

  /** The run as the UI shows it: whether its host approvals can be decided here depends on what the server advertises. */
  async #view(botId: string, run: RunView): Promise<RunViewModel> {
    return withStanding(toRunView(run, await this.#registry.features(botId)), run)
  }

  /** The stream is over: free it. A retained log lingers briefly so a subscriber arriving now still gets the replay. */
  #finish(stream: LiveStream): void {
    stream.sinks.clear()
    if (stream.graceTimer !== null) clearTimeout(stream.graceTimer)
    if (stream.cancelTimer !== null) clearTimeout(stream.cancelTimer)
    stream.graceTimer = stream.cancelTimer = null
    this.#all.delete(stream)
    const retain = stream.log !== null && stream.ended?.type === "end" && stream.ended.error === null
    if (!retain && this.#shared.get(stream.runId) === stream) this.#shared.delete(stream.runId)
    else if (retain) setTimeout(() => { if (this.#shared.get(stream.runId) === stream) this.#shared.delete(stream.runId) }, 5_000).unref?.()
  }

  #close(stream: LiveStream): void {
    stream.abort.abort()
    stream.sinks.clear()
    if (stream.graceTimer !== null) clearTimeout(stream.graceTimer)
    if (stream.cancelTimer !== null) clearTimeout(stream.cancelTimer)
    stream.graceTimer = stream.cancelTimer = null
    this.#all.delete(stream)
    if (this.#shared.get(stream.runId) === stream) this.#shared.delete(stream.runId)
  }
}
