import { createHash } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import type { AgentBackend, QcaOutboundDelivery, QcaOutboundReport, QcaOutboundReview } from "../../vendor/voxloom-agent-client/src/index.ts"
import { isQcaCard, qcaCardIdentity } from "../shared/agent-url.ts"
import type { BackendRegistry } from "./backends.ts"
import type { CollabGrants } from "./collab-grants.ts"
import type { BotKeyStore } from "./key-store.ts"
import type { QcaShellService } from "./qca-shell.ts"
import { workspaceCommand, workspaceTarget } from "./qca-workspace-agent.ts"
import { qcaApi } from "./qca.ts"
import { REGISTERED_FRESH_MS } from "./qca-group.ts"
import { reviewText } from "./qca-review.ts"
import { runQcaForwardTurn } from "./qca-forward-turn.ts"
import type { SettingsStore } from "./settings.ts"

type Session = Awaited<ReturnType<ReturnType<typeof qcaApi>["openSession"]>>
interface OutboundTurn {
  abort: AbortController
  delivery: QcaOutboundDelivery
  session?: Session
  answer?: (delivery: QcaOutboundDelivery) => void
  questionEventId?: string
  authorized: () => boolean
  stopped: ReturnType<typeof Promise.withResolvers<boolean>>
}

/** One worker consumes the account-wide lease queue of one authenticated engine. */
export interface RemoteQcaOutbound {
  engineId: string
  verifyBackend(backend: AgentBackend): Promise<boolean>
  /** Native consent to the exact outbound payload, including when the engine already approved an older lease. */
  confirmQueued(botId: string, message: string): Promise<boolean>
  /** Changes when the server identity, authenticated owner or the bot's explicit grant changes. */
  authorization(botId: string): string | undefined
}

/** The claim has no review digest. Remember the exact reviewed payload only as a bounded hash. */
function approvalKey(item: QcaOutboundReview | QcaOutboundDelivery, grant: string): string {
  return createHash("sha256").update(JSON.stringify([grant, item.callId, item.target.agentId, item.target.cardUrl, item.operation, item.message])).digest("hex")
}

export class QcaOutboundWorker {
  readonly #active = new Map<string, OutboundTurn>()
  #timer: ReturnType<typeof setInterval> | undefined
  #polling = false
  #generation = 0
  #supportedBackend: AgentBackend | undefined
  #reviewing: (() => boolean) | undefined
  #cancelConfirmation: (() => void) | undefined
  readonly #workspaceGrants = new Set<string>()
  readonly #profiles = new Map<string, { generation: number; checked: number; connected: boolean }>()
  readonly #approved = new Map<string, string>()
  /** What the engine said about `qcaOutbound` at the last look (null: not asked yet), and when each managed connection was last registered with it. */
  #capable: boolean | null = null
  readonly #registered = new Map<string, { at: number; grant: string | undefined; failed: boolean }>()

  registeredFor(botId: string, authorization: string): boolean {
    const registration = this.#registered.get(botId)
    return this.#timer !== undefined && registration?.grant === authorization && !registration.failed && Date.now() - registration.at <= REGISTERED_FRESH_MS
      && this.deps.remote?.authorization(botId) === authorization
  }

  registrationFailed(botId: string, authorization: string): boolean {
    const registration = this.#registered.get(botId)
    return this.#timer !== undefined && registration?.grant === authorization && registration.failed
      && this.deps.remote?.authorization(botId) === authorization
  }

  /**
   * What group chat needs to know of this worker: whether it runs, whether the local engine offers `qcaOutbound`, and which managed Qoder
   * connections it has registered (id -> when). The engine's own record is what a group checks; this is the app's side of the same fact.
   */
  groupState(): { running: boolean; capable: boolean | null; registeredAt: ReadonlyMap<string, number> } {
    const registeredAt = new Map<string, number>()
    for (const [id, registration] of this.#registered) {
      if (!registration.failed) registeredAt.set(id, registration.at)
    }
    return { running: this.#timer !== undefined, capable: this.#capable, registeredAt }
  }

  constructor(private readonly deps: {
    registry: BackendRegistry; store: SettingsStore; keys: BotKeyStore; ready: () => boolean
  } & ({
    remote?: undefined
    confirm: (title: string, detail: string, button: string) => Promise<boolean>
    workspace?: QcaShellService
    grants: CollabGrants
  } | { remote: RemoteQcaOutbound })) {}

  start(): void {
    if (this.#timer) return
    this.#timer = setInterval(() => {
      void this.#poll().catch(() => undefined)
    }, 1000)
    this.#timer.unref()
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = undefined
    this.#generation++
    this.#reviewing = undefined
    this.#cancelConfirmation?.()
    this.#workspaceGrants.clear()
    this.#profiles.clear()
    this.#approved.clear()
    this.#registered.clear()
    for (const turn of this.#active.values()) turn.abort.abort()
  }

  async #poll(): Promise<void> {
    for (const turn of this.#active.values()) if (!turn.authorized()) turn.abort.abort()
    if (this.#polling || !this.deps.ready()) return
    const shell = this.deps.remote ? undefined : this.deps.workspace
    if (!shell && !this.deps.remote && !this.deps.store.read().bots.some(bot => bot.managedQca)) return
    const generation = this.#generation
    const live = () => this.#timer !== undefined && this.#generation === generation && this.deps.ready()
    const remote = this.deps.remote
    this.#polling = true
    try {
      const backend = await this.deps.registry.call(remote?.engineId ?? "voxloom", async local => local)
      if (!live()) return
      if (remote && (!await remote.verifyBackend(backend) || !live())) return
      const rows: { id: string; name: string; agentUrl: string; description?: string }[] = this.deps.store.read().bots.filter(bot => bot.managedQca && !bot.id.startsWith("qca_workspace_") && isQcaCard(new URL(bot.agentUrl))
        && (!remote || remote.authorization(bot.id) !== undefined))
      const workspaces = new Map<string, () => boolean>()
      if (shell) for (const region of ["global", "cn"] as const) {
        const generation = shell.workspaceGeneration(region)
        let profile = this.#profiles.get(region)
        if (!profile || profile.generation !== generation || Date.now() - profile.checked >= 15_000) {
          const state = await shell.credentialState({ region }).catch(() => undefined)
          profile = { generation, checked: Date.now(), connected: state?.state === "connected" }
          this.#profiles.set(region, profile)
        }
        if (!profile.connected) continue
        const target = workspaceTarget(region)
        rows.push(target)
        workspaces.set(target.id, () => shell.workspaceGeneration(region) === generation)
      }
      if (!live()) return
      for (const id of this.#registered.keys()) if (!rows.some(bot => bot.id === id)) this.#registered.delete(id)
      if (rows.length === 0) return
      if (this.#supportedBackend !== backend) {
        const capable = backend.registerQcaOutbound !== undefined && (await backend.meta()).capabilities.qcaOutbound === true
        if (!live()) return
        this.#capable = capable
        if (!capable) return
        this.#workspaceGrants.clear()
        this.#supportedBackend = backend
        this.#registered.clear()
      }
      // Snapshot the approved destinations for this pull. A change while the engine is answering
      // invalidates the operation even when a fresh grant for the same bot is already present.
      const scopes = new Map(rows.map(bot => [bot.id, { card: bot.agentUrl, grant: remote?.authorization(bot.id) }]))
      const inScope = (id: string, card: string) => {
        const pinned = scopes.get(id)
        return live() && this.#supportedBackend === backend && pinned?.card === card && (!remote || (pinned.grant !== undefined && remote.authorization(id) === pinned.grant))
          && (id.startsWith("qca_workspace_") ? workspaces.get(id)?.() === true : this.deps.store.read().bots.some(bot => bot.id === id && bot.managedQca && bot.agentUrl === card))
      }
      for (const bot of rows) {
        if (!inScope(bot.id, bot.agentUrl)) continue
        const grant = scopes.get(bot.id)?.grant
        const previous = this.#registered.get(bot.id)
        if (previous && !previous.failed && previous.grant === grant && Date.now() - previous.at < 15_000) continue
        const card = new URL(bot.agentUrl)
        const identity = qcaCardIdentity(card)
        if (!identity) continue
        let failed = false
        try {
          await backend.registerQcaOutbound!({
            agentId: bot.id, ...identity,
            cardUrl: card.href, name: bot.name,
            ...(workspaces.has(bot.id) ? { description: bot.description! } : {}),
          })
        } catch (error) {
          if (!remote) throw error
          failed = true
        }
        if (inScope(bot.id, bot.agentUrl)) this.#registered.set(bot.id, { at: Date.now(), grant, failed })
      }
      const authorized = (id: string, card: string) => {
        if (!inScope(id, card)) return false
        if (!remote) return true
        const registration = this.#registered.get(id)
        return registration !== undefined && !registration.failed && registration.grant === scopes.get(id)?.grant
      }
      if (!live() || this.#cancelConfirmation || (remote && !rows.some(bot => authorized(bot.id, bot.agentUrl)))) return
      // Keep renewing registrations while the native dialog is open. Hold new remote claims until
      // its decision is recorded, so the same payload cannot prompt again through the lease path.
      if (remote && this.#reviewing) {
        if (this.#reviewing()) return
        this.#reviewing = undefined
      }
      if (!this.#reviewing) {
        const reviews = await backend.reviewQcaOutbound!()
        if (!live()) return
        const pending = remote
          ? reviews.find(review => authorized(review.target.agentId, review.target.cardUrl))
          : reviews[0]
        if (pending) {
          const allowed = () => authorized(pending.target.agentId, pending.target.cardUrl)
          this.#reviewing = allowed
          const decide = async () => {
            if (this.deps.remote) {
              const grant = scopes.get(pending.target.agentId)?.grant
              if (!allowed() || grant === undefined) return
              const approve = await this.deps.remote.confirmQueued(pending.target.agentId, pending.message)
              if (this.#reviewing !== allowed || !allowed()) return
              await backend.decideQcaOutbound!({ deliveryId: pending.deliveryId, digest: pending.digest, approve })
              if (approve && this.#reviewing === allowed && allowed()) {
                this.#approved.set(pending.deliveryId, approvalKey(pending, grant))
                // A cache miss always asks again before sending; never keep unlimited review receipts.
                if (this.#approved.size > 256) this.#approved.delete(this.#approved.keys().next().value!)
              }
              return
            }
            const { grants, confirm } = this.deps
            if (pending.target.agentId.startsWith("qca_workspace_")) {
              const key = this.#workspaceKey(pending)
              const approve = key !== undefined && allowed() && (this.#workspaceGrants.has(key) || await confirm(
                "允许本机 Agent 管理 QCA？",
                `Agent ${pending.callerAgentId} 将能在 ${pending.target.region} 区域查看资源、创建环境和 Bot、提交云端任务并下载自己会话的产物，可能产生费用。授权持续到断开或更换连接、退出应用为止。\n\n本次请求\n${pending.message}`,
                "允许管理"))
              if (key && approve && allowed()) this.#workspaceGrants.add(key)
              if (live()) await backend.decideQcaOutbound!({ deliveryId: pending.deliveryId, digest: pending.digest, approve: approve && allowed() })
              return
            }
            let approve = allowed() && grants.has()
            if (allowed() && !approve) {
              const text = reviewText(pending)
              approve = await confirm(text.title, text.detail, text.button)
              if (approve && allowed()) grants.remember()
            }
            if (live()) await backend.decideQcaOutbound!({ deliveryId: pending.deliveryId, digest: pending.digest, approve: approve && allowed() })
          }
          void decide().catch(() => undefined).finally(() => {
            if (this.#reviewing === allowed) this.#reviewing = undefined
          })
          if (remote) return
        }
      }
      if (!live()) return
      const leased = await backend.claimQcaOutbound!()
      if (leased && live()) {
        const { agentId, cardUrl } = leased.target
        const grant = scopes.get(agentId)?.grant
        void this.#deliver(backend, leased, () => authorized(agentId, cardUrl), grant).catch(() => undefined)
      }
    } finally { this.#polling = false }
  }

  /** Already-approved leases can predate this grant. Reconfirm while the exact lease is still ours. */
  async #confirmClaim(backend: AgentBackend, delivery: QcaOutboundDelivery, authorized: () => boolean, remote: RemoteQcaOutbound): Promise<boolean> {
    if (delivery.message === null) return false
    const cancelled = Promise.withResolvers<boolean>()
    let valid = true
    const cancel = () => { valid = false; cancelled.resolve(false) }
    this.#cancelConfirmation = cancel
    const renew = () => backend.renewQcaOutbound!({ deliveryId: delivery.deliveryId, leaseId: delivery.leaseId })
    const interval = setInterval(() => {
      if (!authorized()) cancel()
      else void renew().catch(cancel)
    }, 10_000)
    interval.unref()
    try {
      await renew()
      if (!valid || !authorized()) return false
      const yes = await Promise.race([remote.confirmQueued(delivery.target.agentId, delivery.message), cancelled.promise])
      if (!yes || !valid || !authorized()) return false
      await renew()
      return valid && authorized()
    } catch { return false }
    finally {
      clearInterval(interval)
      if (this.#cancelConfirmation === cancel) this.#cancelConfirmation = undefined
    }
  }

  #workspaceKey(item: QcaOutboundDelivery | QcaOutboundReview): string | undefined {
    const shell = this.deps.remote ? undefined : this.deps.workspace
    const { region, agentId, cardUrl } = item.target
    const target = workspaceTarget(region)
    if (!shell || !item.callerAgentId || agentId !== target.id || cardUrl !== target.agentUrl || item.operation !== "start") return undefined
    try { return JSON.stringify([agentId, shell.workspaceGrant(region, item.callerAgentId)]) }
    catch { return undefined }
  }

  async #deliver(backend: AgentBackend, delivery: QcaOutboundDelivery, authorized: () => boolean, grant: string | undefined): Promise<void> {
    const current = this.#active.get(delivery.callId)
    const send = (state: QcaOutboundReport["state"], sessionId?: string, text?: string) => this.#report(backend, delivery, state, sessionId, text)
    const savedSession = delivery.sessionId ?? undefined
    if (!authorized()) {
      // claim() is account-wide. A previously registered but revoked target still in the engine
      // must never exercise a Qoder credential. Do not acknowledge an unperformed cancellation.
      if (!this.deps.remote && delivery.operation !== "cancel") await send("failed", savedSession)
      return
    }
    if (current && (!current.authorized() || current.delivery.target.agentId !== delivery.target.agentId
      || current.delivery.target.cardUrl !== delivery.target.cardUrl || (savedSession !== undefined && current.session?.id !== savedSession))) {
      if (delivery.operation !== "cancel") await send("unknown", savedSession)
      return
    }

    const remote = this.deps.remote
    const assertAuthorized = () => {
      if (!authorized()) throw new Error("The Qoder collaboration authorization changed.")
    }
    const apiFor = (token: string) => qcaApi(new URL(delivery.target.cardUrl).origin, token, {
      sleep: async ms => { await delay(ms); assertAuthorized() },
    })
    // Remote engines can supply overlapping delivery/call ids. Forward's idempotency namespace
    // belongs to the Qoder account, so bind each remote session to its engine, grant, bot and call.
    const submission = remote
      ? "ssh-" + createHash("sha256").update(JSON.stringify([remote.engineId, grant, delivery.target.agentId, delivery.callId])).digest("hex")
      : delivery.deliveryId
    if (delivery.operation === "cancel") {
      if (current) {
        current.abort.abort()
        if (!await current.stopped.promise) return
      } else if (savedSession !== undefined) {
        if (remote) return // No locally bound turn: an opaque session id cannot authorize cancellation.
        const token = this.deps.keys.get(delivery.target.agentId)
        if (!token) return
        const api = apiFor(token)
        const session = await api.resumeSession(delivery.target.cardUrl, savedSession)
        assertAuthorized()
        await session.cancel(delivery.deliveryId)
      }
      await send("cancelled", savedSession)
      return
    }
    if (delivery.operation === "reply" && (!current?.answer || current.session?.id !== delivery.sessionId
      || delivery.questionEventId !== current.questionEventId || delivery.message === null)) {
      await send("unknown", savedSession)
      return
    }
    if (remote) {
      if (grant === undefined || !delivery.message) {
        // An acknowledged command resumed without its original text cannot be previewed.
        await send("unknown", savedSession)
        return
      }
      const receipt = this.#approved.get(delivery.deliveryId)
      this.#approved.delete(delivery.deliveryId)
      if (receipt !== approvalKey(delivery, grant) && !await this.#confirmClaim(backend, delivery, authorized, remote)) {
        await send("failed", savedSession)
        return
      }
      if (!authorized()) return
    }
    if (delivery.operation === "reply") {
      if (!current?.answer || !current.authorized() || current.questionEventId !== delivery.questionEventId) {
        await send("unknown", savedSession)
        return
      }
      current.answer(delivery)
      return
    }
    if (current !== undefined) { await send("unknown", savedSession); return }
    const turn: OutboundTurn = { abort: new AbortController(), delivery, authorized, stopped: Promise.withResolvers<boolean>() }
    this.#active.set(delivery.callId, turn)
    let reportedSession = savedSession
    const renew = setInterval(() => {
      if (!authorized()) { turn.abort.abort(); return }
      if (turn.answer) return
      const { deliveryId, leaseId } = turn.delivery
      void backend.renewQcaOutbound!({ deliveryId, leaseId }).catch(() => {
        if (turn.delivery.deliveryId === deliveryId && !turn.answer) turn.abort.abort()
      })
    }, 10_000)
    renew.unref()
    try {
      if (delivery.target.agentId.startsWith("qca_workspace_")) {
        const key = this.#workspaceKey(delivery)
        const shell = this.deps.remote ? undefined : this.deps.workspace
        const allowed = () => authorized() && !turn.abort.signal.aborted && !!key && this.#workspaceGrants.has(key) && key === this.#workspaceKey(delivery)
        if (!shell || !allowed()) { await send("failed"); return }
        const result = await workspaceCommand(shell, backend, delivery, allowed)
        if (!allowed()) { await send("failed"); return }
        await backend.reportQcaOutbound!({ deliveryId: delivery.deliveryId, leaseId: delivery.leaseId, eventId: crypto.randomUUID(), state: "completed", ...result })
        return
      }
      const token = this.deps.keys.get(delivery.target.agentId)
      if (!token) { await send("failed", savedSession); return }
      const api = apiFor(token)
      const card = delivery.target.cardUrl
      if (remote && savedSession !== undefined) {
        const bound = await api.openSession(card, submission)
        if (bound.id !== savedSession) { await send("unknown", savedSession); return }
        assertAuthorized()
      }
      const session = savedSession === undefined ? await api.openSession(card, submission)
        : await api.resumeSession(card, savedSession, delivery.lastEventId ?? undefined)
      turn.session = session
      assertAuthorized()
      turn.abort.signal.throwIfAborted()
      if (!savedSession) {
        await send("session_opened", session.id)
        reportedSession = session.id
      }
      await backend.renewQcaOutbound!({ deliveryId: delivery.deliveryId, leaseId: delivery.leaseId })
      assertAuthorized()
      const monitored: Session = { ...session,
        async events() {
          assertAuthorized()
          return await session.events()
        },
        async message(text, id) {
          assertAuthorized()
          await session.message(text, id)
          await send("running", session.id)
        },
        async result(eventId, tool, text, isError) {
          assertAuthorized()
          await session.result(eventId, tool, text, isError)
          if (tool === "flybots_ask_caller") await thisReport()
        },
      }
      const thisReport = () => this.#report(backend, turn.delivery, "running", session.id)
      const output = await runQcaForwardTurn({
        session: monitored, ...(delivery.message === null ? {} : { text: delivery.message }),
        submission, signal: turn.abort.signal,
        tools: {
          flybots_ask_caller: async ({ eventId, arguments: args, signal }) => {
            const question = typeof args.question === "string" ? args.question.trim() : ""
            if (!question || question.length > 4000) return { text: "Provide a brief question for the caller.", isError: true }
            let accept!: (next: QcaOutboundDelivery) => void
            const reply = new Promise<QcaOutboundDelivery>(resolve => { accept = resolve })
            assertAuthorized()
            turn.questionEventId = eventId
            turn.answer = accept
            const aborted = () => turn.answer?.({ ...turn.delivery, message: null })
            signal.addEventListener("abort", aborted, { once: true })
            try {
              await this.#report(backend, turn.delivery, "input_required", session.id, question, eventId)
              const response = await reply
              signal.throwIfAborted()
              turn.delivery = response
              return { text: response.message! }
            } finally {
              signal.removeEventListener("abort", aborted)
              delete turn.answer
              delete turn.questionEventId
            }
          },
        },
      })
      assertAuthorized()
      await this.#report(backend, turn.delivery, "completed", session.id, output)
    } catch (error) {
      const cancelled = turn.abort.signal.aborted && !(error && typeof error === "object" && "code" in error && error.code === "qca_cancel_unconfirmed")
      turn.stopped.resolve(cancelled)
      await this.#report(backend, turn.delivery, cancelled ? "cancelled" : "failed", reportedSession).catch(() => undefined)
    } finally {
      turn.stopped.resolve(false)
      clearInterval(renew)
      this.#active.delete(delivery.callId)
    }
  }

  async #report(backend: AgentBackend, delivery: QcaOutboundDelivery, state: QcaOutboundReport["state"], sessionId?: string, text?: string, eventId: string = crypto.randomUUID()): Promise<void> {
    await backend.reportQcaOutbound!({
      deliveryId: delivery.deliveryId, leaseId: delivery.leaseId, eventId, state,
      ...(sessionId === undefined ? {} : { sessionId }), ...(text === undefined ? {} : { text }),
    })
  }
}
