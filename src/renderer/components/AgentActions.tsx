import { useId, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"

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
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const reorder = onMoveUp !== undefined || onMoveDown !== undefined

  // Portal + fixed positioning anchored to the trigger rect: works identically across all Chromium/Electron builds
  // (including older Linux/CentOS 7 runtimes without Popover API or CSS Anchor Positioning) and escapes sidebar clipping.
  useLayoutEffect(() => {
    if (!open) return
    const element = menu.current
    const button = trigger.current
    if (!element || !button) return
    const pad = 8
    const gap = 4
    const bounds = button.getBoundingClientRect()
    const width = element.offsetWidth
    const height = element.offsetHeight
    const left = Math.max(pad, Math.min(bounds.right - width, window.innerWidth - width - pad))
    const fitsBelow = bounds.bottom + gap + height <= window.innerHeight - pad
    const top = fitsBelow ? bounds.bottom + gap : Math.max(pad, bounds.top - height - gap)
    element.style.left = `${Math.round(left)}px`
    element.style.top = `${Math.round(top)}px`
    element.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true })
    const close = () => setOpen(false)
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || (!element.contains(event.target) && !button.contains(event.target))) close()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      close()
      button.focus({ preventScroll: true })
    }
    const onScroll = (event: Event) => {
      // Only close when an ancestor of the trigger (e.g. the Agent list) scrolls, not unrelated panes like streaming chat.
      if (event.target === document || (event.target instanceof Node && event.target.contains(button))) close()
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("keydown", onKeyDown)
    window.addEventListener("resize", close)
    window.addEventListener("scroll", onScroll, true)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("resize", close)
      window.removeEventListener("scroll", onScroll, true)
    }
  }, [open])

  if (onShare === undefined && onExport === undefined && onDelete === undefined && newGroup === undefined && !reorder) return null

  function act(action: () => void) {
    setOpen(false)
    action()
  }

  const items = (
    <>
      {onMoveUp !== undefined && <button type="button" onClick={() => act(onMoveUp)}>Move up</button>}
      {onMoveDown !== undefined && <button type="button" onClick={() => act(onMoveDown)}>Move down</button>}
      {newGroup !== undefined && <button type="button" disabled={newGroup.disabled !== null} title={newGroup.disabled ?? undefined} onClick={() => act(newGroup.onOpen)}>New group with this Agent…</button>}
      {onShare !== undefined && <button type="button" onClick={() => act(onShare)}>Share over A2A…</button>}
      {onExport !== undefined && <button type="button" onClick={() => act(onExport)}>Export .vxagent…</button>}
      {onDelete !== undefined && <button type="button" className="agent-action-danger" onClick={() => act(onDelete)}>Delete Agent…</button>}
    </>
  )

  return (
    <>
      <button
        ref={trigger}
        className="agent-more"
        type="button"
        aria-controls={id}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Actions for ${name}`}
        onClick={() => setOpen((value) => !value)}
        data-reorder={reorder || undefined}
        title={reorder ? "Drag to reorder or click for actions" : "Agent actions"}
      >⋯</button>
      {typeof document === "undefined"
        ? <div id={id} hidden role="dialog" aria-label={`Actions for ${name}`} className="agent-actions">{items}</div>
        : open && createPortal(
          <div id={id} ref={menu} role="dialog" aria-label={`Actions for ${name}`} className="agent-actions">{items}</div>,
          document.body,
        )}
    </>
  )
}
