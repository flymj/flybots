// Bot details: identity, plain-language description and the Bot's conversations.
// Persistent on desktop, a drawer on tablet, a full level on phone. No
// Template/Identity/Webhook vocabulary — people manage bots and conversations.
import { useLayoutEffect, useRef, useState } from "react"
import { QcaAgentSettings } from "./QcaAgentSettings.tsx"
import type { QcaGateway } from "./gateway.ts"
import type { QcaBot } from "./model.ts"
import { BotTile } from "./BotList.tsx"
import { SessionList } from "./SessionList.tsx"
import { Icon } from "../shared/Icon.tsx"
import type { QcaLayout, WorkspaceApi } from "./useQcaWorkspace.ts"

export type OpenCollaboration = (qcaBotId: string, signal: AbortSignal) => Promise<void>

export function BotInspector({ api, bot, gateway, secureRevision, layout, onClose, onNewConversation, onOpenCollaboration }: {
  api: WorkspaceApi
  bot: QcaBot
  gateway: QcaGateway
  secureRevision: number
  layout: QcaLayout
  onClose: () => void
  onNewConversation?: () => void
  onOpenCollaboration?: OpenCollaboration | undefined
}) {
  const pending = useRef<AbortController | null>(null)
  const [opening, setOpening] = useState(false)
  const [openError, setOpenError] = useState("")
  useLayoutEffect(() => () => pending.current?.abort(), [bot.id])
  async function openCollaboration() {
    if (!onOpenCollaboration || pending.current) return
    const request = new AbortController()
    pending.current = request
    setOpening(true)
    setOpenError("")
    try { await onOpenCollaboration(bot.id, request.signal) }
    catch (error) {
      if (!request.signal.aborted) setOpenError(error instanceof Error ? error.message : "Could not open private collaboration. Try again from this Bot’s details.")
    } finally {
      pending.current = null
      if (!request.signal.aborted) setOpening(false)
    }
  }
  return (
    <aside className="inspector" aria-label={`About ${bot.name}`}>
      <div className="inspector-head">
        <BotTile bot={bot} size="large" />
        <div className="inspector-title">
          <h2 className="inspector-name">{bot.name}</h2>
          <span className="inspector-region">{bot.region === "global" ? "Global region" : "China region"}</span>
        </div>
        {layout !== "desktop" && (
          <button type="button" className="icon-btn plain" aria-label="Close details" onClick={onClose}><Icon name="close" /></button>
        )}
      </div>
      {bot.description !== "" && <p className="inspector-desc">{bot.description}</p>}
      <QcaAgentSettings bot={bot} gateway={gateway} secureRevision={secureRevision} />
      {onOpenCollaboration && (
        <div className="inspector-note">
          <button type="button" className="qbtn" disabled={opening} onClick={() => { void openCollaboration() }}>
            {opening ? "Opening private collaboration…" : "Open private collaboration"}
          </button>
          {openError && <p className="qnotice bad" role="alert">{openError}</p>}
        </div>
      )}
      <SessionList api={api} botId={bot.id} onNewConversation={onNewConversation} />
    </aside>
  )
}