import { useState } from "react"
import type { IpcError, PlacedView, Result } from "../../shared/model.ts"
import type { TurnActions } from "../components/Chat.tsx"
import type { ChatAction, ChatState, Turn } from "../state/chat.ts"
import { cancellableTurn } from "../state/chat.ts"

/** What a chat does with its turns: reply to a question, decide an approval, cancel the run. Shared by the chat and quick-ask windows. */
export function useTurnActions(options: {
  botId: string | null
  conversationId: string | null
  dispatchChat(action: ChatAction): void
  reload?(): void
  /** Quick ask has no approval card: it hands the conversation to the chat window instead. */
  openInFlybots?(): void
  /** "Create on <machine>" created an Agent on another machine: the app selects it and opens its setup conversation. */
  onPlaced?(placed: PlacedView, navigation: number | undefined): void
  navigation?(): number
}): { actions: TurnActions; busyKeys: ReadonlySet<string>; cancel(chat: ChatState): void; refuse(error: IpcError): void } {
  const { botId, conversationId, dispatchChat } = options
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(new Set())

  const withBusy = async <T,>(turn: Turn, work: () => Promise<T>): Promise<T> => {
    setBusyKeys((keys) => new Set(keys).add(turn.key))
    try { return await work() } finally { setBusyKeys((keys) => { const next = new Set(keys); next.delete(turn.key); return next }) }
  }
  const fresh = async (turn: Turn): Promise<Result<import("../../shared/model.ts").RunViewModel> | null> => {
    if (turn.runId === null || conversationId === null || botId === null) return null
    const r = await window.flybots.getRun(botId, turn.runId)
    if (r.ok) dispatchChat({ type: "run", run: r.value })
    return r
  }
  const refuse = (error: IpcError): void => { dispatchChat({ type: "notice", error }) }

  const actions: TurnActions = {
    reply: (turn, message) => withBusy(turn, async () => {
      // The revision must be the run's current one: fetch it right before replying.
      const view = await fresh(turn)
      if (view === null || botId === null) return false
      if (!view.ok) { refuse(view.error); return false }
      const r = await window.flybots.reply(botId, view.value.runId, { expectedRevision: view.value.revision, message })
      if (!r.ok) { refuse(r.error); return false }
      dispatchChat({ type: "run", run: r.value })
      return true
    }),
    loadApprovals: (turn) => fresh(turn),
    decide: (turn, approvalId, decision, where) => withBusy(turn, async () => {
      const intent = options.navigation?.()
      const view = await fresh(turn)
      if (view === null || !view.ok || botId === null) return { consoleOnly: false }
      // A host approval (the Agent's own configuration, a held write-tier tool) carries its own CAS revision; the others use the run's.
      const item = view.value.approvals.find((candidate) => candidate.approvalId === approvalId)
      const r = await window.flybots.approve(botId, view.value.runId, approvalId, { expectedRevision: item?.revision ?? view.value.revision, decision, ...(where === undefined ? {} : { where }) })
      if (r.ok) { dispatchChat({ type: "run", run: r.value }); if (r.value.placed !== undefined) options.onPlaced?.(r.value.placed, intent); return { consoleOnly: false } }
      if (r.error.code === "confirmation_required") return { consoleOnly: true }
      refuse(r.error)
      return { consoleOnly: false }
    }),
    cancelRun: (turn) => {
      if (turn.runId === null || botId === null) return
      void window.flybots.cancel(botId, turn.runId).then((r) => { if (r.ok) dispatchChat({ type: "run", run: r.value }); else refuse(r.error) })
    },
    reload: () => { options.reload?.() },
    openInFlybots: () => { options.openInFlybots?.() },
  }

  const cancel = (chat: ChatState): void => {
    const target = cancellableTurn(chat)
    if (target?.runId == null || botId === null) return
    void window.flybots.cancel(botId, target.runId).then((r) => { if (r.ok) dispatchChat({ type: "run", run: r.value }); else refuse(r.error) })
  }

  return { actions, busyKeys, cancel, refuse }
}
