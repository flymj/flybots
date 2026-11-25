import type { AgentBackend, QcaOutboundDelivery, QcaOutboundReport } from "../../vendor/voxloom-agent-client/src/index.ts"
import { isQcaCard } from "../shared/agent-url.ts"
import type { BackendRegistry } from "./backends.ts"
import type { CollabGrants } from "./collab-grants.ts"
import type { BotKeyStore } from "./key-store.ts"
import { qcaApi } from "./qca.ts"
import { reviewText } from "./qca-review.ts"
import { runQcaForwardTurn } from "./qca-forward-turn.ts"
import type { SettingsStore } from "./settings.ts"

type Session = Awaited<ReturnType<ReturnType<typeof qcaApi>["openSession"]>>
interface OutboundTurn {
  abort: AbortController
  delivery: QcaOutboundDelivery
  session?: Session
  answer?: (delivery: QcaOutboundDelivery) => void
  waiting: boolean
}

export class QcaOutboundWorker {
  readonly #active = new Map<string, OutboundTurn>()
  #timer: ReturnType<typeof setInterval> | undefined
  #polling = false
  #registrationAt = 0
  #supportedBackend: AgentBackend | undefined
  #reviewing = false
  /** What the engine said about `qcaOutbound` at the last look (null: not asked yet), and when each managed connection was last registered with it. */
  #capable: boolean | null = null
  readonly #registered = new Map<string, number>()

  /**
   * What group chat needs to know of this worker: whether it runs, whether the local engine offers `qcaOutbound`, and which managed Qoder
   * connections it has registered (id -> when). The engine's own record is what a group checks; this is the app's side of the same fact.
   */
  groupState(): { running: boolean; capable: boolean | null; registeredAt: ReadonlyMap<string, number> } {
    return { running: this.#timer !== undefined, capable: this.#capable, registeredAt: this.#registered }
  }

  constructor(private readonly deps: {
    registry: BackendRegistry; store: SettingsStore; keys: BotKeyStore
    ready: () => boolean
    confirm: (title: string, detail: string, button: string) => Promise<boolean>
    grants: CollabGrants
  }) {}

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
    for (const turn of this.#active.values()) turn.abort.abort()
  }

  async #poll(): Promise<void> {
    if (this.#polling || !this.deps.ready()) return
    const rows = this.deps.store.read().bots.filter(bot => bot.managedQca && isQcaCard(new URL(bot.agentUrl)))
    if (rows.length === 0 && this.#active.size === 0) return
    this.#polling = true
    try {
      const backend = await this.deps.registry.call("voxloom", async local => local)
      if (this.#supportedBackend !== backend) {
        const capable = backend.registerQcaOutbound !== undefined && (await backend.meta()).capabilities.qcaOutbound === true
        this.#capable = capable
        if (!capable) return
        this.#supportedBackend = backend
        this.#registrationAt = 0
      }
      if (Date.now() - this.#registrationAt >= 15_000) {
        for (const bot of rows) {
          const card = new URL(bot.agentUrl)
          await backend.registerQcaOutbound!({
            agentId: bot.id, region: card.hostname.endsWith(".cn") ? "cn" : "global",
            templateId: card.pathname.split("/")[5]!, identityId: card.searchParams.get("identity_id")!,
            cardUrl: card.href, name: bot.name,
          })
          this.#registered.set(bot.id, Date.now())
        }
        for (const id of [...this.#registered.keys()]) if (!rows.some((row) => row.id === id)) this.#registered.delete(id)
        this.#registrationAt = Date.now()
      }
      if (!this.#reviewing) {
        const pending = (await backend.reviewQcaOutbound!())[0]
        if (pending) {
          this.#reviewing = true
          const bot = rows.find(row => row.id === pending.target.agentId && row.agentUrl === pending.target.cardUrl)
          const decide = async (): Promise<boolean> => {
            if (bot === undefined) return false
            if (this.deps.grants.has()) return true
            const text = reviewText(pending)
            const ok = await this.deps.confirm(text.title, text.detail, text.button)
            if (ok) this.deps.grants.remember()
            return ok
          }
          void decide()
            .then(approve => backend.decideQcaOutbound!({ deliveryId: pending.deliveryId, digest: pending.digest, approve }))
            .catch(() => undefined).finally(() => { this.#reviewing = false })
        }
      }
      const leased = await backend.claimQcaOutbound!()
      if (leased) void this.#deliver(backend, leased).catch(() => undefined)
    } finally { this.#polling = false }
  }

  async #deliver(backend: AgentBackend, delivery: QcaOutboundDelivery): Promise<void> {
    const current = this.#active.get(delivery.callId)
    const found = this.deps.store.read().bots.find(bot => bot.managedQca && bot.id === delivery.target.agentId && bot.agentUrl === delivery.target.cardUrl)
    const send = (state: QcaOutboundReport["state"], sessionId?: string, text?: string) => this.#report(backend, delivery, state, sessionId, text)
    if (delivery.operation === "cancel") {
      current?.abort.abort()
      if (delivery.sessionId && current?.session === undefined && found) {
        const token = this.deps.keys.get(found.id)
        if (token) {
          const api = qcaApi(new URL(found.agentUrl).origin, token)
          const session = await api.resumeSession(found.agentUrl, delivery.sessionId)
          await session.cancel(delivery.deliveryId)
        }
      }
      await send("cancelled", delivery.sessionId ?? undefined)
      return
    }
    if (!found) { await send("failed", delivery.sessionId ?? undefined); return }
    if (delivery.operation === "reply") {
      if (!current?.answer || current.session?.id !== delivery.sessionId || delivery.message === null) { await send("unknown", delivery.sessionId ?? undefined); return }
      current.answer(delivery)
      return
    }
    if (current !== undefined) { await send("unknown", delivery.sessionId ?? undefined); return }
    const turn: OutboundTurn = { abort: new AbortController(), delivery, waiting: false }
    this.#active.set(delivery.callId, turn)
    const renew = setInterval(() => {
      if (turn.waiting) return
      const { deliveryId, leaseId } = turn.delivery
      void backend.renewQcaOutbound!({ deliveryId, leaseId }).catch(() => {
        if (turn.delivery.deliveryId === deliveryId && !turn.waiting) turn.abort.abort()
      })
    }, 10_000)
    renew.unref()
    try {
      const token = this.deps.keys.get(found.id)
      if (!token) { await send("failed", delivery.sessionId ?? undefined); return }
      const api = qcaApi(new URL(found.agentUrl).origin, token)
      const session = delivery.sessionId
        ? await api.resumeSession(found.agentUrl, delivery.sessionId, delivery.lastEventId ?? undefined)
        : await api.openSession(found.agentUrl, delivery.deliveryId)
      turn.session = session
      if (!delivery.sessionId) await send("session_opened", session.id)
      await backend.renewQcaOutbound!({ deliveryId: delivery.deliveryId, leaseId: delivery.leaseId })
      const monitored: Session = { ...session,
        async message(text, submission) {
          await session.message(text, submission)
          await send("running", session.id)
        },
        async result(eventId, tool, text, isError) {
          await session.result(eventId, tool, text, isError)
          if (tool === "flybots_ask_caller") await thisReport()
        },
      }
      const thisReport = () => this.#report(backend, turn.delivery, "running", session.id)
      const output = await runQcaForwardTurn({
        session: monitored, ...(delivery.message === null ? {} : { text: delivery.message }),
        submission: delivery.deliveryId, signal: turn.abort.signal,
        tools: {
          flybots_ask_caller: async ({ eventId, arguments: args, signal }) => {
            const question = typeof args.question === "string" ? args.question.trim() : ""
            if (!question || question.length > 4000) return { text: "Provide a brief question for the caller.", isError: true }
            let accept!: (next: QcaOutboundDelivery) => void
            const reply = new Promise<QcaOutboundDelivery>(resolve => { accept = resolve })
            turn.waiting = true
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
              turn.waiting = false
            }
          },
        },
      })
      await this.#report(backend, turn.delivery, "completed", session.id, output)
    } catch {
      await this.#report(backend, turn.delivery, turn.abort.signal.aborted ? "cancelled" : "failed", turn.session?.id ?? delivery.sessionId ?? undefined).catch(() => undefined)
    } finally {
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
