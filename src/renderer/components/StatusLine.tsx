import type { AppStatus } from "../../shared/model.ts"
import { MODEL_LOADING_DETAIL, MODEL_LOADING_TEXT } from "../state/models-loading.ts"
import { describeStatus, shortcutNote } from "../state/status-text.ts"

export function StatusLine({
  status,
  onRetry,
  onAddModel,
  hasConfiguredModels,
  onOpenModels,
  modelLoading = false,
}: {
  status: AppStatus | null
  onRetry(): void
  /** Present when the selected server can take a model from this app. */
  onAddModel?: (() => void) | undefined
  /** True when the selected VoxLoom already has shared models configured. */
  hasConfiguredModels?: boolean | undefined
  /** Present when the user can jump directly to the Models view. */
  onOpenModels?: (() => void) | undefined
  /** The engine says its executor has not read the new model yet (`GET /models` `executorCurrent`): said until it is true. */
  modelLoading?: boolean | undefined
}) {
  const line = describeStatus(status, { canAddModel: onAddModel !== undefined, ...(hasConfiguredModels === undefined ? {} : { hasConfiguredModels }) })
  const shortcut = shortcutNote(status)
  return (
    <footer className={`status status-${line.tone}`} role="status">
      <span className="dot" aria-hidden="true" />
      <div className="status-body">
        <span className="status-text">{line.text}</span>
        {line.detail !== undefined && <span className="status-detail"> {line.detail}</span>}
        {modelLoading && line.tone !== "bad" && <div className="status-model-loading" title={MODEL_LOADING_DETAIL}>{MODEL_LOADING_TEXT}</div>}
        {line.command !== undefined && <pre className="command">{line.command}</pre>}
        {shortcut !== null && <div className="status-shortcut">{shortcut}</div>}
      </div>
      {line.chooseDefaultModel === true && onOpenModels !== undefined && <button className="primary" onClick={onOpenModels}>Choose default model</button>}
      {line.addModel === true && onAddModel !== undefined && <button className="primary" onClick={onAddModel}>Add a model…</button>}
      {line.retry && <button onClick={onRetry}>Retry</button>}
      {status !== null && <span className="versions" title="app / SDK / Agent API">v{status.versions.app} · SDK {status.versions.sdk}</span>}
    </footer>
  )
}
