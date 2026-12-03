import { useId, useLayoutEffect, useRef, type ReactNode } from "react"

export function AgentSettingsDialog({ title, className, onDismiss, children }: { title: string; className?: string; onDismiss(): void; children: ReactNode }) {
  const panel = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useLayoutEffect(() => {
    const dialog = panel.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return <dialog ref={panel} className={className ? `agent-settings-dialog ${className}` : "agent-settings-dialog"} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onDismiss() }}
    onClick={event => { if (event.target === event.currentTarget) onDismiss() }}>
    <header className="agent-settings-dialog-head">
      <h2 id={titleId}>{title}</h2>
      <button type="button" aria-label="Close settings" onClick={onDismiss}>×</button>
    </header>
    <div className="agent-settings-dialog-body">{children}</div>
  </dialog>
}
