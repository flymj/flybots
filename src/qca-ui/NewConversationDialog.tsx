import type { AgentModelOption } from "../shared/agent-settings.ts"
import { QcaModal } from "./AccountPanel.tsx"
import { QcaModelFields, useQcaModelChoice } from "./QcaModelFields.tsx"
import type { QcaBot } from "./model.ts"
import type { WorkspaceApi } from "./useQcaWorkspace.ts"

export function NewConversationDialog({ bot, api, loadModels, onClose }: {
  bot: QcaBot
  api: WorkspaceApi
  loadModels: (botId: string) => Promise<AgentModelOption[]>
  onClose: () => void
}) {
  const creation = api.state.sessionCreations[bot.id]
  const failed = creation?.status === "failed" ? creation : undefined
  const selection = useQcaModelChoice(bot.id, loadModels, failed?.modelOverride)

  return (
    <QcaModal label="New conversation" onClose={onClose}>
      <h2>New conversation</h2>
      <p className="qdialog-sub">Model and reasoning choices apply only to this new conversation.</p>
      <form className="qconversation-form" onSubmit={event => {
        event.preventDefault()
        if (selection.invalidSelection) return
        api.createSession(bot.id, selection.choice)
        onClose()
      }}>
        <QcaModelFields selection={selection} defaultLabel="Bot default" />
        {failed && <p role="alert">{failed.message}</p>}
        <div className="qdialog-actions">
          <button type="button" className="qbtn" onClick={onClose}>Cancel</button>
          <button type="submit" className="qbtn primary" disabled={selection.invalidSelection}>{failed ? "Retry" : "Start conversation"}</button>
        </div>
      </form>
    </QcaModal>
  )
}
