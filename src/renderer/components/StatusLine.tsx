import type { AppStatus } from "../../shared/model.ts"
import { describeStatus } from "../state/status-text.ts"

export function StatusLine({ status, onRetry, onOpenConsole }: { status: AppStatus | null; onRetry(): void; onOpenConsole(): void }) {
  const line = describeStatus(status)
  return (
    <footer className={`status status-${line.tone}`} role="status">
      <span className="dot" aria-hidden="true" />
      <div className="status-body">
        <span className="status-text">{line.text}</span>
        {line.detail !== undefined && <span className="status-detail"> {line.detail}</span>}
        {line.command !== undefined && <pre className="command">{line.command}</pre>}
      </div>
      {line.retry && <button onClick={onRetry}>Retry</button>}
      {line.openConsole && <button className="quiet" onClick={onOpenConsole}>Console</button>}
      {status !== null && <span className="versions" title="app / SDK / Agent API">v{status.versions.app} · SDK {status.versions.sdk}</span>}
    </footer>
  )
}
