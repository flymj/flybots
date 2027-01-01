// The desktop A2A gateway (mobile-A2A plan, Task 3): the shared workspace's `A2aGateway` implemented over the
// existing BotsService/A2aBot, plus the run streams behind the a2aShell IPC channels.
//
// Credential boundary: no key, pin or callable URL is returned. `A2aBot.backend()` already builds the vendored
// `createA2aBackend` with the keyring key and the origin-guarded, certificate-pinned fetch; this service only names
// bots and runs. Import (`a2aPaste`) reads the clipboard in the main process, parses it with `readConnection` and
// hands it to `BotsService.connectVerified` — the page gets the bot view only.
//
// Streams follow the run-channel pattern of runs.ts: one channel per run (`flybots:a2aRun:<runId>`), the vendored
// logged events forwarded as they are, one end frame (the final RunView, or the error). A stream nobody watches
// stops; a window that navigates or closes detaches everywhere.
import { createHash } from "node:crypto"
import { basename, extname } from "node:path"
import { readBundleFile, writeBundleFile } from "./bundle-files.ts"
import { safeFileName, type AttachmentFiles } from "./attachments.ts"
import { ATTACH_LIMITS, SAVE_ALL_NAME, saveAllTooLarge } from "../shared/attachments.ts"
import { zipOf } from "../shared/zip.ts"
import { sniffImage } from "./attachment-bytes.ts"
import type { A2aPickedFile, A2aSaveFiles, A2aShowFile } from "../shared/ipc.ts"
import { AgentApiError, type AgentBackend, type ConversationHistory, type LoggedRunEvent, type RunView } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { A2aGateway } from "../qca-ui/a2a-gateway.ts"
import type { A2aBotHistorySnapshot, A2aHistoryMap } from "../qca-ui/a2a-history.ts"
import type { A2aBot as A2aBotView, A2aImportResult } from "../qca-ui/a2a-model.ts"
import { a2aRunChannel, type A2aCardView, type A2aRunStreamMessage, type A2aShellRunInput } from "../shared/ipc.ts"
import type { RunStreamMessage } from "../shared/model.ts"
import { A2aBot, type BotsService } from "./a2a-bots.ts"
import { readConnection } from "./a2a-connection.ts"
import { A2aHistoryStore } from "./a2a-history-store.ts"
import type { BackendRegistry } from "./backends.ts"
import type { ClipboardLike } from "./desktop.ts"
import { toIpcError } from "./project.ts"
import { memorySettingsIo, type SettingsIo } from "./settings.ts"

/**
 * What an A2A run stream writes to. The renderer's sink (the runs' RunSink) carries every frame family on its own
 * channel, so a RunSink satisfies this and A2A frames travel on the run's own channel, never a local-run channel.
 */
export interface A2aFrameSink {
  send(channel: string, message: A2aRunStreamMessage | RunStreamMessage): boolean
}

export interface A2aShellOptions {
  /** After `start`, how long the stream waits for the first subscriber. */
  attachGraceMs?: number
  /** After a cancel, how long the stream may stay open before it is aborted. */
  cancelGraceMs?: number
  /** Events kept per live run for late subscribers. */
  maxRetainedEvents?: number
}

export interface A2aShellDeps {
  registry: BackendRegistry
  bots: BotsService
  clipboard: ClipboardLike
  /** Where imported A2A conversation history lives (`a2a-history.json`); in memory when absent (tests). */
  historyIo?: SettingsIo
  files?: Pick<AttachmentFiles, "chooseOpen" | "chooseSave">
  preview?: (bytes: Uint8Array) => Promise<void>
  options?: A2aShellOptions
}

/**
 * A problem that says the connection itself is wrong (key, pin, address): the bot needs re-import, not a retry.
 * Tradeoff: `A2aBot.describe()` exposes only the redacted problem text, not the error code, so we cannot branch on
 * `code`. We therefore match the card-endpoint 404 phrasing ("endpoint was not found") specifically, rather than any
 * "not found": a transient task/run `not_found` must leave the bot reachable, not mark the whole connection invalid.
 */
const INVALID_PROBLEM = /refused|needs a key|not granted|endpoint was not found|certificate|did not answer as an A2A|secure storage|could not be read/iu

/** The desktop gateway routes by bot id. The shared workspace only needs a
 *  stable, non-callable scope, including for legacy ids that are not DNS labels. */
function logicalAddress(id: string): string {
  const label = /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/u.test(id) ? id : createHash("sha256").update(id).digest("hex").slice(0, 32)
  return `https://${label}.invalid/agent`
}

class LiveRun {
  readonly sinks = new Set<A2aFrameSink>()
  readonly abort = new AbortController()
  /** Null once the log outgrew its bound. */
  log: LoggedRunEvent[] | null = []
  ended: A2aRunStreamMessage | null = null
  graceTimer: ReturnType<typeof setTimeout> | null = null
  cancelTimer: ReturnType<typeof setTimeout> | null = null
  constructor(readonly botId: string, readonly runId: string, readonly after: number | undefined) {}
}

export class A2aShellService implements A2aGateway {
  readonly #deps: A2aShellDeps
  readonly #attachGraceMs: number
  readonly #cancelGraceMs: number
  readonly #maxRetained: number
  readonly #shared = new Map<string, LiveRun>()
  readonly #all = new Set<LiveRun>()
  readonly #picked = new Map<string, { owner: object; bot: A2aBot; view: A2aPickedFile; bytes: Uint8Array; busy: boolean }>()
  readonly #history: A2aHistoryStore

  constructor(deps: A2aShellDeps) {
    this.#deps = deps
    this.#attachGraceMs = deps.options?.attachGraceMs ?? 15_000
    this.#cancelGraceMs = deps.options?.cancelGraceMs ?? 10_000
    this.#maxRetained = deps.options?.maxRetainedEvents ?? 20_000
    this.#history = new A2aHistoryStore(deps.historyIo ?? memorySettingsIo())
  }

  /** Number of streams currently open (tests, and a guard against leaks). */
  get open(): number { return this.#all.size }

  // ------------------------------------------------------------ A2aGateway

  /** The imported peers as the shared Bots list shows them: host, address and state, never a key or a pin. */
  async a2aBots(): Promise<A2aBotView[]> {
    const peers = this.#deps.registry.list().filter((bot): bot is A2aBot => bot instanceof A2aBot)
    return await Promise.all(peers.map(async (bot) => {
      const view = await bot.describe()
      const state = view.capabilities !== null ? "ready" as const : view.problem !== undefined && INVALID_PROBLEM.test(view.problem) ? "invalid" as const : "unreachable" as const
      return {
        id: bot.id, kind: "a2a" as const, name: bot.name, host: bot.host, agentUrl: logicalAddress(bot.id),
        description: "", streaming: view.capabilities?.streaming === true, state,
        ...(view.problem === undefined ? {} : { problem: view.problem }),
      }
    }))
  }

  /** Desktop has no camera flow: the owner's Share card is copied and pasted (or shown as a QR for the phone). */
  async a2aScan(): Promise<A2aImportResult> {
    throw new AgentApiError("unsupported", "Scanning a QR needs the phone camera. On this computer, copy the connection from the owner's Share card and use Paste.", 0)
  }

  /** The clipboard is read and parsed here; the key goes to the keyring, never back to the page.
   *  `readConnection` also refuses a pasted QCA Forward card URL (`qca_forward_card`) with Connect Qoder
   *  guidance before any peer test — that card belongs to the QCA account flow, not the Share import. */
  async a2aPaste(captured?: string): Promise<A2aImportResult> {
    const connection = readConnection(captured ?? await this.#deps.clipboard.readText())
    const checked = await this.#deps.bots.test(connection)
    if (!checked.ok) throw new AgentApiError(checked.code, checked.message, 0)
    if (!checked.keyVerified) throw new AgentApiError("not_granted", "The published Agent did not verify this key.", 0)
    const view = this.#deps.bots.connectVerified(connection)
    return { bot: { id: view.id, kind: "a2a", name: view.name, host: new URL(connection.agentUrl).host, agentUrl: logicalAddress(view.id), description: checked.description, streaming: checked.streaming, state: "ready" } }
  }

  async a2aRemove({ botId }: { botId: string }): Promise<void> {
    this.#deps.bots.remove(botId)
    this.stopBot(botId)
    this.#history.removeBot(botId)
  }

  /** Local sanitized conversation history for imported A2A peers (offline-readable; no keys or origins). */
  async a2aLoadHistory(): Promise<A2aHistoryMap> {
    const peerIds = this.#deps.registry.list().filter((bot): bot is A2aBot => bot instanceof A2aBot).map((bot) => bot.id)
    return this.#history.readAll(peerIds)
  }

  /** Persist sanitized conversation history for one imported A2A peer. */
  async a2aSaveHistory({ botId, snapshot }: { botId: string; snapshot: A2aBotHistorySnapshot }): Promise<void> {
    this.#peer(botId)
    this.#history.saveBot(botId, snapshot)
  }

  /** The real vendored backend, for main-process callers. The page gets the IPC proxy instead. */
  async a2aBackend({ botId }: { botId: string }): Promise<AgentBackend> {
    this.#peer(botId)
    return await this.#deps.registry.call(botId, async (backend) => backend)
  }

  // ------------------------------------------------------------ IPC operations

  async card(botId: string): Promise<A2aCardView> {
    this.#peer(botId)
    return await this.#deps.registry.call(botId, async (backend) => ({ meta: await backend.meta(), agents: await backend.agents() }))
  }

  async pickFiles(botId: string, owner: object): Promise<A2aPickedFile[]> {
    const bot = this.#peer(botId)
    if (!this.#deps.files) throw new AgentApiError("unsupported", "File selection is unavailable. Restart Flybots.", 0)
    const paths = await this.#deps.files.chooseOpen()
    if (!paths?.length || this.#peer(botId) !== bot) return []
    const limit = new AgentApiError("invalid_request", "Choose up to 8 files totaling at most 8 MiB.", 400)
    if (paths.length > 8) throw limit
    let remaining = 8 * 1024 * 1024
    const picked = paths.map(path => {
      const result = readBundleFile(path, remaining)
      if (!result.ok) {
        if (result.reason === "too_large") throw limit
        throw new AgentApiError("invalid_request", "Cannot read the selected file. Choose a readable file.", 400)
      }
      const { bytes } = result
      remaining -= bytes.length
      const name = safeFileName(basename(path))
      const types = new Map([[".txt", "text/plain"], [".md", "text/markdown"], [".pdf", "application/pdf"], [".json", "application/json"], [".csv", "text/csv"]])
      const mediaType = sniffImage(bytes) ?? types.get(extname(name).toLowerCase()) ?? "application/octet-stream"
      const view = { handle: crypto.randomUUID(), name, sizeBytes: bytes.length, mediaType }
      return { owner, bot, view, bytes, busy: false }
    })
    for (const item of picked) this.#picked.set(item.view.handle, item)
    let size = 0, count = 0
    for (const [handle, item] of [...this.#picked].reverse()) {
      size += item.bytes.length
      if (++count > 128 || size > 32 * 1024 * 1024) this.#picked.delete(handle)
    }
    return picked.map(item => item.view)
  }

  async showFile(input: A2aShowFile): Promise<void> {
    const backend = await this.a2aBackend(input)
    if (!backend.getRunArtifactContent) throw new AgentApiError("unsupported", "Attachment unavailable. Request a new copy.", 0)
    const { bytes } = await backend.getRunArtifactContent(input.runId, input.revisionId)
    if (input.action === "preview") {
      if (this.#deps.preview && sniffImage(bytes)) {
        try { return await this.#deps.preview(bytes) } catch { /* offer Save below */ }
      }
      throw new AgentApiError("unsupported", "Cannot preview this image. Save it to view it locally.", 0)
    }
    await this.#write(safeFileName(input.name), bytes, "Could not save this attachment. Choose another location.")
  }

  /** Several files of one run as one ZIP, where the save dialog says. A file that cannot be had stops it, by name. */
  async saveFiles(input: A2aSaveFiles): Promise<void> {
    const backend = await this.a2aBackend(input)
    if (!backend.getRunArtifactContent) throw new AgentApiError("unsupported", "Attachment unavailable. Request a new copy.", 0)
    const files: Array<{ name: string; bytes: Uint8Array }> = []
    let total = 0
    for (const { revisionId, name } of input.files) {
      const { bytes } = await backend.getRunArtifactContent(input.runId, revisionId).catch((error: unknown) => {
        throw error instanceof AgentApiError ? new AgentApiError(error.code, `${name}: ${error.message}`, error.status) : error
      })
      total += bytes.length
      if (total > ATTACH_LIMITS.saveAllPeerBytes) throw new AgentApiError("payload_too_large", saveAllTooLarge(ATTACH_LIMITS.saveAllPeerBytes), 0)
      files.push({ name: safeFileName(name), bytes })
    }
    await this.#write(SAVE_ALL_NAME, zipOf(files, new Date()), "Could not save these attachments. Choose another location.")
  }

  async #write(name: string, bytes: Uint8Array, problem: string): Promise<void> {
    try {
      if (!this.#deps.files) throw new Error()
      const target = await this.#deps.files.chooseSave(name)
      if (target) writeBundleFile(target.path, bytes, { overwrite: target.exists })
    } catch { throw new AgentApiError("invalid_request", problem, 0) }
  }

  async run(input: A2aShellRunInput, owner?: object): Promise<RunView | ConversationHistory | Array<{ conversationId: string; run: RunView }>> {
    const bot = this.#peer(input.botId)
    if (input.op === "start") {
      const items = (input.handles ?? []).map(handle => {
        const item = this.#picked.get(handle)
        if (!item || item.owner !== owner || item.bot !== bot || item.busy) throw new AgentApiError("invalid_request", "Attachment unavailable or already sending. Select it again.", 400)
        return item
      })
      if (items.reduce((n, item) => n + item.bytes.length, 0) > 8 * 1024 * 1024) throw new AgentApiError("invalid_request", "Remove files to stay within 8 MiB.", 400)
      const files = items.map(({ view, bytes }) => ({ name: view.name, mediaType: view.mediaType, contentBase64: Buffer.from(bytes).toString("base64") }))
      for (const item of items) item.busy = true
      let run: RunView
      try {
        run = await this.#deps.registry.call(input.botId, (backend) => backend.startRun({
          agent: input.agent, input: input.input, idempotencyKey: crypto.randomUUID(),
          ...(files.length && { files }),
          ...(input.conversation === undefined ? {} : { conversation: input.conversation }),
          ...(input.context === undefined ? {} : { context: input.context }),
        }))
        for (const item of items) this.#picked.delete(item.view.handle)
      } finally { for (const item of items) item.busy = false }
      const stream = this.#open(input.botId, run.taskId, undefined, true)
      stream.graceTimer = setTimeout(() => { if (stream.sinks.size === 0) this.#close(stream, "No subscriber attached in time.") }, this.#attachGraceMs)
      return run
    }
    if (input.op === "get") return await this.#deps.registry.call(input.botId, (backend) => backend.getRun(input.runId))
    if (input.op === "reply") return await this.#deps.registry.call(input.botId, (backend) => backend.reply(input.runId, { expectedRevision: input.expectedRevision, message: input.message }))
    if (input.op === "recent") {
      return await this.#deps.registry.call(input.botId, async (backend) =>
        backend.listRecentRuns ? await backend.listRecentRuns({ ...(input.limit === undefined ? {} : { limit: input.limit }) }) : [],
      )
    }
    return await this.#deps.registry.call(input.botId, (backend) => backend.conversationRuns(input.conversationId, { limit: input.limit ?? 100 }))
  }

  /** Subscribes this window to a run's frames (or detaches it). Live streams replay what the late subscriber missed. */
  attachEvents(input: { botId: string; runId: string; after?: number; detach?: true }, sink: A2aFrameSink): void {
    this.#peer(input.botId)
    const existing = this.#shared.get(input.runId)
    if (input.detach === true) {
      // Detach every stream of this run for the window: the shared one and any private overflow replay.
      for (const stream of [...this.#all]) {
        if (stream.runId !== input.runId) continue
        if (stream.sinks.delete(sink) && stream.sinks.size === 0 && stream.graceTimer === null) this.#close(stream, "The subscriber detached.")
      }
      return
    }
    if (existing !== undefined && existing.botId !== input.botId) throw new AgentApiError("invalid_request", "This run belongs to another bot.", 0)
    if (existing !== undefined && existing.log !== null && existing.ended === null) { this.#join(existing, sink, input.after); return }
    if (existing !== undefined && existing.ended?.type === "end" && existing.ended.error === null && existing.log !== null) { this.#replay(existing, sink, input.after); return }
    // No live stream, or one that outgrew its log: this subscriber gets its own, replayed by the backend.
    const stream = this.#open(input.botId, input.runId, input.after, existing === undefined)
    this.#join(stream, sink, input.after)
  }

  async cancelRun(botId: string, runId: string): Promise<RunView> {
    this.#peer(botId)
    const run = await this.#deps.registry.call(botId, (backend) => backend.cancel(runId))
    for (const stream of this.#all) {
      if (stream.runId !== runId || stream.cancelTimer !== null) continue
      stream.cancelTimer = setTimeout(() => this.#close(stream, "The run was cancelled and its stream closed."), this.#cancelGraceMs)
    }
    return run
  }

  /** The renderer behind `sink` is gone (navigation, close): drop it everywhere, stop streams nobody watches. */
  detach(sink: A2aFrameSink): void {
    for (const [handle, item] of this.#picked) if (item.owner === sink) this.#picked.delete(handle)
    for (const stream of [...this.#all]) {
      if (stream.sinks.delete(sink) && stream.sinks.size === 0 && stream.graceTimer === null) this.#close(stream)
    }
  }

  /** A bot was removed: stop its streams. */
  stopBot(botId: string): void {
    for (const [handle, item] of this.#picked) if (item.bot.id === botId) this.#picked.delete(handle)
    for (const stream of [...this.#all]) if (stream.botId === botId) this.#close(stream, "The bot was removed.")
  }

  /** App quit: abort everything. */
  dispose(): void {
    this.#picked.clear()
    for (const stream of [...this.#all]) this.#close(stream, "The app is closing.")
  }

  // ------------------------------------------------------------ internals

  #peer(botId: string): A2aBot {
    const bot = this.#deps.registry.get(botId)
    if (!(bot instanceof A2aBot)) throw new AgentApiError("invalid_request", "Only an imported A2A bot can be used here.", 0)
    return bot
  }

  #open(botId: string, runId: string, after: number | undefined, shared: boolean): LiveRun {
    const stream = new LiveRun(botId, runId, after)
    this.#all.add(stream)
    if (shared) this.#shared.set(runId, stream)
    void this.#pump(stream)
    return stream
  }

  #join(stream: LiveRun, sink: A2aFrameSink, after: number | undefined): void {
    if (stream.graceTimer !== null) { clearTimeout(stream.graceTimer); stream.graceTimer = null }
    // A replay and the registration happen in the same tick, so no event can fall between them.
    if (!this.#replay(stream, sink, after)) return
    if (stream.ended === null) stream.sinks.add(sink)
  }

  /** Sends what the stream has logged so far (and its end, if over). False when the sink is gone. */
  #replay(stream: LiveRun, sink: A2aFrameSink, after: number | undefined): boolean {
    const channel = a2aRunChannel(stream.runId)
    for (const event of stream.log ?? []) {
      if (after !== undefined && event.readSeq <= after) continue
      if (!sink.send(channel, { type: "event", event })) { stream.sinks.delete(sink); this.#closeIfUnwatched(stream); return false }
    }
    if (stream.ended !== null && !sink.send(channel, stream.ended)) return false
    return true
  }

  #closeIfUnwatched(stream: LiveRun): void {
    if (stream.sinks.size === 0 && stream.graceTimer === null && stream.ended === null) this.#close(stream)
  }

  #broadcast(stream: LiveRun, message: A2aRunStreamMessage): void {
    const channel = a2aRunChannel(stream.runId)
    for (const sink of [...stream.sinks]) if (!sink.send(channel, message)) stream.sinks.delete(sink)
    if (stream.sinks.size === 0 && stream.graceTimer === null && message.type === "event") this.#close(stream)
  }

  async #pump(stream: LiveRun): Promise<void> {
    let end: A2aRunStreamMessage
    try {
      for await (const logged of this.#deps.registry.events(stream.botId, stream.runId, { ...(stream.after === undefined ? {} : { after: stream.after }), signal: stream.abort.signal })) {
        if (stream.log !== null) {
          if (stream.log.length >= this.#maxRetained) stream.log = null
          else stream.log.push(logged)
        }
        this.#broadcast(stream, { type: "event", event: logged })
        if (stream.abort.signal.aborted) return
      }
      const final = await this.#deps.registry.call(stream.botId, (backend) => backend.getRun(stream.runId)).catch(() => null)
      end = { type: "end", run: final, error: null }
    } catch (error) {
      if (stream.abort.signal.aborted) return // stopped on purpose: nobody is waiting for an end message
      end = { type: "end", run: null, error: toIpcError(error) }
    }
    if (stream.abort.signal.aborted) return
    stream.ended = end
    this.#broadcast(stream, end)
    this.#finish(stream)
  }

  /** The stream is over: free it. A retained log lingers briefly so a subscriber arriving now still gets the replay. */
  #finish(stream: LiveRun): void {
    stream.sinks.clear()
    if (stream.graceTimer !== null) clearTimeout(stream.graceTimer)
    if (stream.cancelTimer !== null) clearTimeout(stream.cancelTimer)
    stream.graceTimer = stream.cancelTimer = null
    this.#all.delete(stream)
    const retain = stream.log !== null && stream.ended?.type === "end" && stream.ended.error === null
    if (!retain && this.#shared.get(stream.runId) === stream) this.#shared.delete(stream.runId)
    else if (retain) setTimeout(() => { if (this.#shared.get(stream.runId) === stream) this.#shared.delete(stream.runId) }, 5_000).unref?.()
  }

  /**
   * Stops a stream for good. Every close path (cancel grace, stopBot, dispose, last detach) first sends one terminal
   * end frame carrying the reason, so a proxy iterator waiting on the channel ends instead of hanging on an abort.
   * The `stream_closed` code marks an intentional stop: the proxy reads it as a clean end, not a failure.
   */
  #close(stream: LiveRun, reason = "The run stream was closed."): void {
    if (stream.ended === null) {
      const end: A2aRunStreamMessage = { type: "end", run: null, error: { code: "stream_closed", message: reason } }
      stream.ended = end
      const channel = a2aRunChannel(stream.runId)
      for (const sink of [...stream.sinks]) sink.send(channel, end)
    }
    stream.abort.abort()
    stream.sinks.clear()
    if (stream.graceTimer !== null) clearTimeout(stream.graceTimer)
    if (stream.cancelTimer !== null) clearTimeout(stream.cancelTimer)
    stream.graceTimer = stream.cancelTimer = null
    this.#all.delete(stream)
    if (this.#shared.get(stream.runId) === stream) this.#shared.delete(stream.runId)
  }
}
