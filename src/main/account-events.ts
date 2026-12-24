// Consumes each VoxLoom engine's account event stream (Agent API capability `accountEvents`) in the main process and tells the chat
// window, in the narrowest words, which list to read again. Electron-free and injectable.
//
// Rules (design: Implementation notes, "account events"):
//  - one subscription per VoxLoom-kind bot whose engine is up and whose `meta()` offers the capability; never for an A2A bot;
//  - it follows the engine: `reconcile()` is called whenever an engine's state or key may have changed. A new `generation` (the
//    local key rotates on every engine start) replaces the subscription; an engine that went away, or a removed bot, stops it;
//  - the resume cursor lives here and never leaves: the SDK resumes within one connection, this service resumes across its
//    own restarts (backoff after a final error, one credential refresh after `unauthorized`);
//  - what is forwarded is `{ botId, kind }`, coalesced to at most one per kind per bot per window (for `groups`: per group, and the hint
//    names that group: `{ botId, kind: "groups", groupId }`). No account id, Agent id, token, origin or sequence number crosses; the
//    group's unread count is read from the engine's own list when the page reads it again, never counted from a sequence number here.
import { AgentApiError, subscribeAccountEvents, supportsAccountEvents, type AccountEventMessage } from "../../vendor/voxloom-agent-client/src/index.ts"
import { GROUP_ID } from "../shared/groups.ts"
import { CONVERSATION_ID, type AccountHint, type AccountHintKind, type AgentTarget } from "../shared/ipc.ts"
import type { A2aApprovalNotice, WakeStartedNotice, WatchStatusView, WatchTriggeredNotice } from "../shared/model.ts"
import type { BackendRegistry } from "./backends.ts"

/** The group a `groups` hint is about, when the frame names a well-formed one. The only identifier a hint carries; no sequence number crosses. */
export function hintGroupIdOf(message: AccountEventMessage): string | undefined {
  const groupId = (message as { groupId?: unknown }).groupId
  return typeof groupId === "string" && GROUP_ID.test(groupId) ? groupId : undefined
}

const ID_PART = /^[A-Za-z0-9._:@-]{1,128}$/u

/** What a hint of this kind names besides the bot, from a well-formed frame; null for a frame that lacks it (a `pins`, `dream`, `wake` or `a2a_approval` hint without its subject tells the page nothing). */
export function hintExtraOf(kind: AccountHintKind, message: AccountEventMessage): { groupId?: string; agent?: AgentTarget; conversationId?: string; ownerAccountId?: string; taskId?: string; count?: number } | null {
  if (kind === "wake") {
    // Only a turn the engine started to wake the Agent; the run id stays here (the page reads the conversation and attaches through its own history).
    const r = message as { ownerAccountId?: unknown; agentId?: unknown; conversationId?: unknown; origin?: unknown }
    return r.origin === "wake" && typeof r.ownerAccountId === "string" && typeof r.agentId === "string" && typeof r.conversationId === "string"
      && ID_PART.test(r.ownerAccountId) && ID_PART.test(r.agentId) && CONVERSATION_ID.test(r.conversationId)
      ? { agent: { ownerAccountId: r.ownerAccountId, agentId: r.agentId }, conversationId: r.conversationId } : null
  }
  if (kind === "a2a_approval") {
    const r = message as { taskId?: unknown; ownerAccountId?: unknown; approvals?: unknown }
    if (typeof r.taskId !== "string" || !ID_PART.test(r.taskId) || typeof r.ownerAccountId !== "string" || !ID_PART.test(r.ownerAccountId)) return null
    if (!Array.isArray(r.approvals) || r.approvals.length < 1 || r.approvals.length > 64) return null
    return { ownerAccountId: r.ownerAccountId, taskId: r.taskId, count: r.approvals.length }
  }
  if (kind === "groups") { const groupId = hintGroupIdOf(message); return groupId === undefined ? {} : { groupId } }
  if (kind === "pins") { const groupId = hintGroupIdOf(message); return groupId === undefined ? null : { groupId } }
  if (kind === "dream") {
    const r = message as { ownerAccountId?: unknown; agentId?: unknown }
    return typeof r.ownerAccountId === "string" && typeof r.agentId === "string" && ID_PART.test(r.ownerAccountId) && ID_PART.test(r.agentId) ? { agent: { ownerAccountId: r.ownerAccountId, agentId: r.agentId } } : null
  }
  return {}
}

/** An engine as the app sees it: `generation` is null while it cannot be called, otherwise an opaque string that changes when its credential does. */
export interface EngineProbe { botId: string; generation: string | null }

export interface AccountEventsOptions {
  registry: Pick<BackendRegistry, "get" | "has">
  engines(): readonly EngineProbe[]
  emit(hint: AccountHint): void
  /** Optional main-process hook when a background Watch triggers, expires or fails (for unfocused OS notifications). */
  onWatchTriggered?(notice: WatchTriggeredNotice): void
  /** Optional main-process hook when the engine starts a turn to wake an Agent with finished background work (for unfocused OS notifications). */
  onWakeStarted?(notice: WakeStartedNotice): void
  /** Optional main-process hook when an inbound A2A task parks for the owner's approval (for unfocused OS notifications). */
  onA2aApproval?(notice: A2aApprovalNotice): void
  /** Optional main-process hook when an Agent wants something done with the person's friends (`friend.asked`). The page is told nothing. */
  onFriendAsked?(botId: string, askId: string): void
  /** Minimum gap between two hints of one kind for one bot. */
  coalesceMs?: number
  /** Wait after the n-th failure in a row (n from 1). */
  backoffMs?(failures: number): number
  /** Injectable timer: returns its cancel. */
  schedule?(fn: () => void, ms: number): () => void
}

interface Subscription {
  generation: string
  abort: AbortController
}
interface Throttle { cancel: () => void; dirty: boolean }

const defaultBackoff = (failures: number): number => Math.min(30_000, 1_000 * 2 ** (failures - 1))
const defaultSchedule = (fn: () => void, ms: number): (() => void) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer) }

/** The page-facing kind of a frame, or null for one that tells the page nothing (`ready`, an unknown type). */
export function hintKindOf(message: AccountEventMessage): AccountHintKind | null {
  switch (message.type) {
    case "agent.changed": return "agents"
    case "models.changed": return "models"
    case "change.pending": case "change.settled": return "changes"
    case "group.changed": case "group.activity": return "groups"
    case "pin.changed": return "pins"
    case "dream.report": return "dream"
    case "watch.changed": case "watch.triggered": return "watches"
    case "twin.draft": return "twin_drafts"
    case "contact.changed": return "contacts"
    case "team.changed": return "teams"
    case "friend.changed": return "friends"
    case "conversation.run_started": return "wake"
    case "a2a.approval": return "a2a_approval"
    case "a2a.inbound": return "a2a_inbound"
    case "reset": return "reset"
    default: return null
  }
}

export class AccountEventsService {
  readonly #o: AccountEventsOptions
  readonly #subs = new Map<string, Subscription>()
  /** Bots whose engine does not offer the stream (or answered that it has none), by the generation that was asked. */
  readonly #unsupported = new Map<string, string>()
  readonly #cursors = new Map<string, number>()
  /** Bots that were connected once: their next `ready` means events may have been missed. */
  readonly #seen = new Set<string>()
  readonly #throttles = new Map<string, Throttle>()
  readonly #wait = new Set<() => void>()
  #stopped = false

  constructor(options: AccountEventsOptions) { this.#o = options }

  /** The bots with a live subscription (for tests and diagnostics). */
  get active(): string[] { return [...this.#subs.keys()] }

  /** Brings the subscriptions in line with the engines: start for a ready one, replace after a key change, stop for one that went or was removed. */
  reconcile(): void {
    if (this.#stopped) return
    const wanted = new Map<string, string>()
    for (const { botId, generation } of this.#o.engines()) {
      if (generation !== null && this.#o.registry.get(botId)?.kind === "voxloom") wanted.set(botId, generation)
    }
    for (const [botId, sub] of [...this.#subs]) {
      if (wanted.get(botId) !== sub.generation) { sub.abort.abort(); this.#subs.delete(botId) }
    }
    for (const botId of [...this.#unsupported.keys()]) if (wanted.get(botId) !== this.#unsupported.get(botId)) this.#unsupported.delete(botId)
    for (const botId of new Set([...this.#cursors.keys(), ...this.#seen])) if (!this.#o.registry.has(botId)) this.#forget(botId)
    for (const [botId, generation] of wanted) {
      if (this.#subs.has(botId) || this.#unsupported.get(botId) === generation) continue
      const sub: Subscription = { generation, abort: new AbortController() }
      this.#subs.set(botId, sub)
      void this.#run(botId, sub)
    }
  }

  /** Ends everything (the app is quitting). */
  stop(): void {
    this.#stopped = true
    for (const sub of this.#subs.values()) sub.abort.abort()
    this.#subs.clear()
    for (const cancel of [...this.#wait]) cancel()
    for (const throttle of this.#throttles.values()) throttle.cancel()
    this.#throttles.clear()
  }

  #forget(botId: string): void {
    this.#cursors.delete(botId)
    this.#seen.delete(botId)
    this.#unsupported.delete(botId)
    for (const [key, throttle] of [...this.#throttles]) if (key.startsWith(`${botId}\0`)) { throttle.cancel(); this.#throttles.delete(key) }
  }

  #sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const cancel = (this.#o.schedule ?? defaultSchedule)(() => { this.#wait.delete(cancel); signal.removeEventListener("abort", onAbort); resolve() }, ms)
      const onAbort = (): void => { cancel(); this.#wait.delete(cancel); resolve() }
      this.#wait.add(cancel)
      signal.addEventListener("abort", onAbort, { once: true })
    })
  }

  async #run(botId: string, sub: Subscription): Promise<void> {
    const { signal } = sub.abort
    let failures = 0
    while (!signal.aborted) {
      const bot = this.#o.registry.get(botId)
      if (bot === undefined) return
      try {
        const backend = await bot.backend()
        if (signal.aborted) return
        if (backend.accountEvents === undefined || !supportsAccountEvents(await backend.meta())) { this.#unsupported.set(botId, sub.generation); this.#end(botId, sub); return }
        const after = this.#cursors.get(botId)
        const subscription = subscribeAccountEvents(backend, (message) => {
          failures = 0
          this.#onMessage(botId, sub, message)
        }, { ...(after === undefined ? {} : { after }), signal })
        await subscription.done
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof AgentApiError && (error.status === 404 || error.code === "unsupported" || error.code === "forbidden" || error.code === "not_granted")) {
          // An engine that has no such route, or does not allow this key to read it, will not change its mind until it restarts.
          this.#unsupported.set(botId, sub.generation); this.#end(botId, sub); return
        }
        if (error instanceof AgentApiError && error.code === "unauthorized") await bot.refreshCredential().catch(() => false)
      }
      if (signal.aborted) return
      failures += 1
      await this.#sleep((this.#o.backoffMs ?? defaultBackoff)(failures), signal)
    }
  }

  #end(botId: string, sub: Subscription): void { if (this.#subs.get(botId) === sub) this.#subs.delete(botId) }

  #onMessage(botId: string, sub: Subscription, message: AccountEventMessage): void {
    if (sub.abort.signal.aborted || this.#subs.get(botId) !== sub) return
    if (typeof message.seq === "number") this.#cursors.set(botId, message.seq)
    if (message.type === "ready") {
      // The first `ready` of a bot is where the page's lists already are; a later one comes after a gap (the SDK hides it while resuming).
      if (this.#seen.has(botId)) this.#hint(botId, "reset")
      this.#seen.add(botId)
      return
    }
    if (message.type === "friend.asked") {
      const { askId } = message as { askId?: unknown }
      if (typeof askId === "string" && ID_PART.test(askId)) try { this.#o.onFriendAsked?.(botId, askId) } catch { /* a listener never breaks the event stream */ }
      return
    }
    const kind = hintKindOf(message)
    if (kind === null) return
    if (message.type === "watch.triggered" && this.#o.onWatchTriggered !== undefined) {
      const m = message as Record<string, unknown>
      const watchId = typeof m.watchId === "string" && ID_PART.test(m.watchId) ? m.watchId : null
      const status = typeof m.status === "string" ? m.status : "triggered"
      const title = typeof m.title === "string" ? m.title.slice(0, 160) : ""
      const ownerAccountId = typeof m.ownerAccountId === "string" && ID_PART.test(m.ownerAccountId) ? m.ownerAccountId : null
      const agentId = typeof m.agentId === "string" && ID_PART.test(m.agentId) ? m.agentId : null
      const conversationId = typeof m.conversationId === "string" && m.conversationId !== "" ? m.conversationId.slice(0, 64) : null
      if (watchId !== null && ownerAccountId !== null && agentId !== null) {
        try {
          this.#o.onWatchTriggered({ botId, watchId, status: status as WatchStatusView, title: title || "后台监控", ownerAccountId, agentId, conversationId })
        } catch { /* notification listener never breaks the event stream */ }
      }
    }
    const extra = hintExtraOf(kind, message)
    if (kind === "wake") {
      // Never coalesced: each wake names its own conversation, and a window would hide the second one.
      if (extra?.agent !== undefined && extra.conversationId !== undefined) {
        const { agent, conversationId } = extra
        this.#send(botId, kind, extra)
        try { this.#o.onWakeStarted?.({ botId, ownerAccountId: agent.ownerAccountId, agentId: agent.agentId, conversationId }) } catch { /* notification listener never breaks the event stream */ }
      }
      return
    }
    if (kind === "a2a_approval") {
      // Never coalesced: each frame names its own parked task, and a window would hide the second one.
      if (extra?.ownerAccountId !== undefined && extra.taskId !== undefined && extra.count !== undefined) {
        const { ownerAccountId, taskId, count } = extra
        this.#send(botId, kind, extra)
        try { this.#o.onA2aApproval?.({ botId, ownerAccountId, taskId, count }) } catch { /* notification listener never breaks the event stream */ }
      }
      return
    }
    if (extra !== null) this.#hint(botId, kind, extra)
  }

  /** Leading edge now, then at most one more per window if anything arrived inside it. */
  #hint(botId: string, kind: AccountHintKind, extra: { groupId?: string; agent?: AgentTarget } = {}): void {
    // One window per bot, kind and subject (a group, an Agent): a burst in one group does not hide a change in another.
    const subject = extra.groupId ?? (extra.agent === undefined ? undefined : `${extra.agent.ownerAccountId}\u0001${extra.agent.agentId}`)
    const key = `${botId}\0${kind}${subject === undefined ? "" : `\0${subject}`}`
    const open = this.#throttles.get(key)
    if (open !== undefined) { open.dirty = true; return }
    this.#send(botId, kind, extra)
    const window = (): void => {
      const throttle = this.#throttles.get(key)
      if (throttle === undefined) return
      if (!throttle.dirty || !this.#o.registry.has(botId)) { this.#throttles.delete(key); return }
      throttle.dirty = false
      this.#send(botId, kind, extra)
      throttle.cancel = (this.#o.schedule ?? defaultSchedule)(window, this.#o.coalesceMs ?? 300)
    }
    this.#throttles.set(key, { dirty: false, cancel: (this.#o.schedule ?? defaultSchedule)(window, this.#o.coalesceMs ?? 300) })
  }

  #send(botId: string, kind: AccountHintKind, extra: { groupId?: string; agent?: AgentTarget; conversationId?: string; ownerAccountId?: string; taskId?: string; count?: number }): void {
    if (kind === "wake") { if (extra.agent !== undefined && extra.conversationId !== undefined) this.#o.emit({ botId, kind, agent: extra.agent, conversationId: extra.conversationId }) }
    else if (kind === "a2a_approval") { if (extra.ownerAccountId !== undefined && extra.taskId !== undefined && extra.count !== undefined) this.#o.emit({ botId, kind, ownerAccountId: extra.ownerAccountId, taskId: extra.taskId, count: extra.count }) }
    else if (kind === "groups") this.#o.emit({ botId, kind, ...(extra.groupId === undefined ? {} : { groupId: extra.groupId }) })
    else if (kind === "pins") { if (extra.groupId !== undefined) this.#o.emit({ botId, kind, groupId: extra.groupId }) }
    else if (kind === "dream") { if (extra.agent !== undefined) this.#o.emit({ botId, kind, agent: extra.agent }) }
    else this.#o.emit({ botId, kind })
  }
}
