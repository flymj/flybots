import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Icon } from "../../shared/Icon.tsx"
import { jumpItems, matchingItems, type Destination, type JumpSource } from "../state/navigation.ts"

type Props = { source: JumpSource; onPick(target: Destination): void }

/** The lists keep polling even when folded. Use the same projection here, without expanding them or changing their order. */
export function QuickSwitch({ source, onPick }: Props) {
  const [open, setOpen] = useState(false)
  const mac = typeof navigator !== "undefined" && /Mac/u.test(navigator.platform)
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return
      if (!(mac ? event.metaKey : event.ctrlKey) || document.querySelector('dialog[open], [role="dialog"]:not([hidden])')) return
      event.preventDefault()
      setOpen(true)
    }
    window.addEventListener("keydown", shortcut)
    return () => window.removeEventListener("keydown", shortcut)
  }, [mac])

  return <>
    <button className="quick-switch" type="button" onClick={() => setOpen(true)} aria-label="Quick switch"
      aria-haspopup="dialog" aria-keyshortcuts={mac ? "Meta+k" : "Control+k"} title="Find an Agent, group or page">
      <Icon name="search" size={16} /> Quick switch <kbd>{mac ? "⌘K" : "Ctrl K"}</kbd>
    </button>
    {open && createPortal(<Switcher source={source} onClose={() => setOpen(false)} onPick={onPick} />, document.body)}
  </>
}

function Switcher({ source, onClose, onPick }: Props & { onClose(): void }) {
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const listId = useId()
  const [value, setValue] = useState("")
  const [key, setKey] = useState<string | null>(null)
  const items = useMemo(() => jumpItems(source), [source])
  const results = useMemo(() => matchingItems(items, value), [items, value])
  const available = results.filter(item => item.disabled === undefined)
  const active = available.find(item => item.key === key) ?? available[0]

  useLayoutEffect(() => {
    // The built-in IME renders in document.body too. A native modal would hide its candidate list.
    const app = document.getElementById("root")
    const previous = document.activeElement
    if (app) app.inert = true
    input.current?.focus()
    return () => {
      if (app) app.inert = false
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" })
  }, [active?.key, value])

  const select = (target: Destination) => {
    onClose()
    onPick(target)
  }

  return <div className="switch-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return
      if (event.key === "Escape") { event.preventDefault(); onClose() }
      if (event.key === "Tab") {
        event.preventDefault()
        if (event.target === input.current) event.currentTarget.querySelector("button")?.focus()
        else input.current?.focus()
      }
    }}>
    <section className="switch-dialog" role="dialog" aria-modal="true" aria-label="Quick switch">
      <div className="switch-field">
        <Icon name="search" size={20} />
        <input type="text" ref={input} role="combobox" aria-label="Find an Agent, group or page" placeholder="Find an Agent, group or page"
          autoComplete="off" spellCheck={false} aria-autocomplete="list" aria-expanded="true" aria-controls={listId}
          aria-activedescendant={active ? listId + "-active" : undefined}
          value={value} onChange={event => { setValue(event.target.value); setKey(null) }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || !active) return
            if (event.key === "Enter") {
              event.preventDefault()
              select(active.target)
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault()
              const step = event.key === "ArrowDown" ? 1 : -1
              setKey(available[(available.indexOf(active) + step + available.length) % available.length]!.key)
            }
          }} />
        <button type="button" onClick={onClose} aria-label="Close quick switch"><Icon name="close" size={17} /></button>
      </div>
      <ul className="switch-results" id={listId} ref={list} role="listbox" aria-label="Matches">
        {results.map(item => <li key={item.key} role="option" id={item === active ? listId + "-active" : undefined}
          aria-selected={item === active} aria-disabled={item.disabled !== undefined} onMouseDown={event => event.preventDefault()}
          onClick={() => { if (item.disabled === undefined) select(item.target) }}>
          <Icon name={item.icon} size={18} />
          <span className="switch-label">{item.label}</span>
          {item.draft && <span className="draft-mark">Draft</span>}
          {item.unread && <span className="unread-dot" aria-label="New activity" />}
          <span className="switch-detail">{item.detail}</span>
          {item.disabled && <span className="switch-disabled">{item.disabled}</span>}
        </li>)}
      </ul>
      {results.length === 0 && <p role="status">No matches. Try a shorter name or a machine name.</p>}
      <div className="switch-hint">Try “unread” or “draft” · ↑ ↓ to move · Enter to open · Esc to close</div>
    </section>
  </div>
}
