import { engineWords } from "../../shared/engine-words.ts"
import { useEffect } from "react"
import { useNow } from "../hooks/use-now.ts"
import type { BotView } from "../../shared/model.ts"
import { entryFor, type ChangesState } from "../state/changes.ts"
import { NEEDS_NEWER_VOXLOOM } from "../state/management.ts"
import { ChangeCard, type ChangeCardActions } from "./ChangeCard.tsx"

interface Props {
  bot: BotView | null
  changes: ChangesState
  actions: ChangeCardActions
  onRefresh(): void
  onClearSettled(): void
}

/** Every Change waiting for the owner, wherever it was raised: a chat here, another conversation, or the app itself. */
export function ChangesView({ bot, changes, actions, onRefresh, onClearSettled }: Props) {
  const now = useNow()
  useEffect(() => { onRefresh() }, [])
  const gated = bot?.capabilities?.changes === false
  const ids = changes.inbox
  const settledShown = ids.some((id) => changes.entries[id]?.change.state !== "pending")
  return (
    <section className="changes-view" aria-label="Changes waiting for you">
      <h2>Changes</h2>
      {gated && <p className="note warn" role="status">{engineWords(NEEDS_NEWER_VOXLOOM)}</p>}
      {!gated && (
        <>
          <div className="choices">
            <button onClick={onRefresh} disabled={changes.inboxStatus === "loading"}>{changes.inboxStatus === "loading" ? "Refreshing…" : "Refresh"}</button>
            {settledShown && <button className="quiet" onClick={onClearSettled}>Clear decided</button>}
          </div>
          {changes.inboxStatus === "failed" && changes.inboxError !== null && (
            <p className="note warn" role="alert">Could not read the waiting Changes: {changes.inboxError.message} ({changes.inboxError.code})</p>
          )}
          {changes.inboxStatus === "ready" && ids.length === 0 && <p className="empty">Nothing is waiting for you. Changes that an Agent proposes, and ones that VoxLoom holds for you, show up here.</p>}
          {ids.map((id) => { const entry = changes.entries[id]; return entry === undefined ? null : <ChangeCard key={id} entry={entryFor(changes, entry.change)} now={now} actions={actions} /> })}
        </>
      )}
    </section>
  )
}
