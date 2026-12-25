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
    <button className="quick-switch" type="button" onClick={() => setOpen(true)} aria-label="搜索"
      aria-haspopup="dialog" aria-keyshortcuts={mac ? "Meta+k" : "Control+k"} title="查找 Agent、群聊或设置">
      <Icon name="search" size={16} /> 搜索 <kbd>{mac ? "⌘K" : "Ctrl K"}</kbd>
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
    <section className="switch-dialog" role="dialog" aria-modal="true" aria-label="搜索">
      <div className="switch-field">
        <Icon name="search" size={20} />
        <input type="text" ref={input} role="combobox" aria-label="查找 Agent、群聊或设置" placeholder="查找 Agent、群聊或设置"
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
        <button type="button" onClick={onClose} aria-label="关闭搜索"><Icon name="close" size={17} /></button>
      </div>
      <ul className="switch-results" id={listId} ref={list} role="listbox" aria-label="搜索结果">
        {results.map(item => <li key={item.key} role="option" id={item === active ? listId + "-active" : undefined}
          aria-selected={item === active} aria-disabled={item.disabled !== undefined} onMouseDown={event => event.preventDefault()}
          onClick={() => { if (item.disabled === undefined) select(item.target) }}>
          <Icon name={item.icon} size={18} />
          <span className="switch-label">{item.label}</span>
          {item.draft && <span className="draft-mark">草稿</span>}
          {item.unread && <span className="unread-dot" aria-label="有新动态" />}
          <span className="switch-detail">{item.detail}</span>
          {item.disabled && <span className="switch-disabled">{item.disabled}</span>}
        </li>)}
      </ul>
      {results.length === 0 && <p role="status">没有找到。换个短一点的名字，或者试试电脑名。</p>}
      <div className="switch-hint">输入“未读”或“草稿”可以筛选 · ↑ ↓ 选择 · Enter 打开 · Esc 关闭</div>
    </section>
  </div>
}
