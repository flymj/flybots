import { useId, useRef } from "react"

export function AgentActions({ name, onShare, onExport, onMoveUp, onMoveDown }: {
  name: string
  onShare?: (() => void) | undefined
  onExport?: (() => void) | undefined
  onMoveUp?: (() => void) | undefined
  onMoveDown?: (() => void) | undefined
}) {
  const id = useId()
  const menu = useRef<HTMLDivElement>(null)
  const reorder = onMoveUp !== undefined || onMoveDown !== undefined
  if (onShare === undefined && onExport === undefined && !reorder) return null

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
        {onShare !== undefined && <button type="button" onClick={() => act(onShare)}>Share over A2A…</button>}
        {onExport !== undefined && <button type="button" onClick={() => act(onExport)}>Export .vxagent…</button>}
      </div>
    </>
  )
}
