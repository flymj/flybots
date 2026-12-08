import { useId, useRef } from "react"

export function AgentActions({ name, newGroup, onShare, onExport, onDelete, onMoveUp, onMoveDown }: {
  name: string
  /** "New group with this Agent…": `disabled` is the reason it cannot be used (shown as its title); the entry is never hidden for it. */
  newGroup?: { disabled: string | null; onOpen(): void } | undefined
  onShare?: (() => void) | undefined
  onExport?: (() => void) | undefined
  onDelete?: (() => void) | undefined
  onMoveUp?: (() => void) | undefined
  onMoveDown?: (() => void) | undefined
}) {
  const id = useId()
  const menu = useRef<HTMLDivElement>(null)
  const reorder = onMoveUp !== undefined || onMoveDown !== undefined
  if (onShare === undefined && onExport === undefined && onDelete === undefined && newGroup === undefined && !reorder) return null

  function act(action: () => void) {
    menu.current?.hidePopover()
    action()
  }

  return (
    <>
      <button className="agent-more" type="button" popoverTarget={id} aria-haspopup="dialog" aria-label={`Actions for ${name}`}
        data-reorder={reorder || undefined} title={reorder ? "Drag to reorder or click for actions" : "Agent actions"}>⋯</button>
      <div id={id} ref={menu} popover="auto" role="dialog" aria-label={`Actions for ${name}`} className="agent-actions">
        {onMoveUp !== undefined && <button type="button" onClick={() => act(onMoveUp)}>Move up</button>}
        {onMoveDown !== undefined && <button type="button" onClick={() => act(onMoveDown)}>Move down</button>}
        {newGroup !== undefined && <button type="button" disabled={newGroup.disabled !== null} title={newGroup.disabled ?? undefined} onClick={() => act(newGroup.onOpen)}>New group with this Agent…</button>}
        {onShare !== undefined && <button type="button" onClick={() => act(onShare)}>Share over A2A…</button>}
        {onExport !== undefined && <button type="button" onClick={() => act(onExport)}>Export .vxagent…</button>}
        {onDelete !== undefined && <button type="button" className="agent-action-danger" onClick={() => act(onDelete)}>Delete Agent…</button>}
      </div>
    </>
  )
}
