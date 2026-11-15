import type { AppStatus } from "../../shared/model.ts"
import { describeStatus, shortcutNote } from "../state/status-text.ts"

export function StatusLine({ status, onRetry, onOpenConsole, onAddModel }: { status: AppStatus | null; onRetry(): void; onOpenConsole(): void; /** Present when the selected server can take a model from this app. */ onAddModel?: (() => void) | undefined }) {
  const line = describeStatus(status, { canAddModel: onAddModel !== undefined })
  const shortcut = shortcutNote(status)
  return (
    <footer className={`status status-${line.tone}`} role="status">
      <span className="dot" aria-hidden="true" />
      <div className="status-body">
        <span className="status-text">{line.text}</span>
        {line.detail !== undefined && <span className="status-detail"> {line.detail}</span>}
        {line.command !== undefined && <pre className="command">{line.command}</pre>}
        {shortcut !== null && <div className="status-shortcut">{shortcut}</div>}
      </div>
      {line.addModel === true && onAddModel !== undefined && <button className="primary" onClick={onAddModel}>Add a model…</button>}
      {line.retry && <button onClick={onRetry}>Retry</button>}
      {line.openConsole && <button className="quiet" onClick={onOpenConsole}>Console</button>}
      {status !== null && <span className="versions" title="app / SDK / Agent API">v{status.versions.app} · SDK {status.versions.sdk}</span>}
    </footer>
  )
}
