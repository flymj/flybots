import { MessageImages } from "./MessageImages.tsx"
import { useEffect, useRef, useState, type RefObject } from "react"
import type { QcaGateway } from "./gateway.ts"
import type { AgentSessionModelOverride } from "../shared/agent-settings.ts"
import { QcaModal } from "./AccountPanel.tsx"
import { QcaModelFields, useQcaModelChoice } from "./QcaModelFields.tsx"
import type { WorkspaceApi } from "./useQcaWorkspace.ts"

export interface ComposerDictation {
  start(): Promise<{ text: string }>
  stop(): Promise<void>
  cancel(): Promise<void>
}

function SessionModelDialog({ botId, initial, load, save, onClose }: {
  botId: string
  initial?: AgentSessionModelOverride | undefined
  load: NonNullable<QcaGateway["sessionModels"]>
  save(choice: AgentSessionModelOverride | null): Promise<void>
  onClose(): void
}) {
  const choice = useQcaModelChoice(botId, load, initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  return <QcaModal label="Conversation model" busy={busy} onClose={onClose}>
    <h2>Conversation model</h2>
    <form className="qconversation-form" onSubmit={async event => {
      event.preventDefault()
      if (busy || choice.invalidSelection) return
      setBusy(true)
      setError("")
      try { await save(choice.choice ?? null); onClose() }
      catch (cause) { setError(cause instanceof Error ? cause.message : "Could not change the model. Try again.") }
      finally { setBusy(false) }
    }}>
      <QcaModelFields selection={choice} defaultLabel="Bot default" busy={busy} />
      {error && <p role="alert">{error}</p>}
      <div className="qdialog-actions">
        <button type="button" className="qbtn" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="qbtn primary" disabled={busy || choice.invalidSelection}>{busy ? "Saving…" : "Apply"}</button>
      </div>
    </form>
  </QcaModal>
}

export function ComposerTools({ api, sessionId, botId, model, load, dictation, field }: {
  api: WorkspaceApi
  sessionId: string
  botId: string
  model?: AgentSessionModelOverride | undefined
  load?: QcaGateway["sessionModels"]
  dictation?: ComposerDictation | undefined
  field: RefObject<HTMLTextAreaElement | null>
}) {
  const entry = api.state.conversations[sessionId]
  const tools = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const touchStart = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    const input = field.current
    const card = tools.current?.closest(".composer-card")
    if (!input || !card) return
    const expand = () => setExpanded(true)
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !card.contains(event.target)) { setExpanded(false); setAttachmentMenu(false) }
    }
    if (input === document.activeElement) expand()
    input.addEventListener("focus", expand)
    document.addEventListener("pointerdown", outside, true)
    return () => {
      input.removeEventListener("focus", expand)
      document.removeEventListener("pointerdown", outside, true)
    }
  }, [field])
  const [attachmentMenu, setAttachmentMenu] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [listening, setListening] = useState(false)
  const active = useRef(false)
  useEffect(() => () => {
    if (active.current) { active.current = false; void dictation?.cancel().catch(() => {}) }
  }, [dictation])
  const dictate = async () => {
    if (!dictation) return
    api.dispatch({ type: "composerError", sessionId })
    try {
      if (active.current) { await dictation.stop(); return }
      field.current?.blur()
      active.current = true
      setListening(true)
      try {
        const { text } = await dictation.start()
        const input = field.current
        if (!active.current || !input || !text) return
        const start = input.selectionStart
        const next = input.value.slice(0, start) + text + input.value.slice(input.selectionEnd)
        api.dispatch({ type: "draft", sessionId, text: next })
        requestAnimationFrame(() => {
          if (input.isConnected) { input.focus(); input.setSelectionRange(start + text.length, start + text.length) }
        })
      } finally { active.current = false; setListening(false) }
    } catch (cause) { api.dispatch({ type: "composerError", sessionId, error: cause instanceof Error ? cause.message : "Dictation failed. Try again." }) }
  }
  const update = api.updateSessionModel
  return <>
    <div ref={tools} className="composer-tools" data-pinned={expanded || listening || choosing || entry?.pickingAttachment || undefined} role="group" aria-label="Message tools"
      onMouseDown={event => { if (document.activeElement === field.current) event.preventDefault() }}
      onTouchStart={event => {
        const touch = event.touches[0]
        touchStart.current = event.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY } : null
      }}
      onTouchCancel={() => { touchStart.current = null }}
      onTouchEnd={event => {
        // Activate before WebKit's emulated mouse events blur the field and move the composer.
        const start = touchStart.current
        touchStart.current = null
        const touch = event.changedTouches[0]
        if (!start || !touch || !event.cancelable || event.touches.length) return
        if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 12) return
        const button = (event.target as Element).closest("button")
        if (!button || button.disabled || !button.contains(document.elementFromPoint(touch.clientX, touch.clientY))) return
        event.preventDefault()
        button.click()
      }}>
      {api.pickAttachment && <button type="button" className="tool-attach" aria-label="Add attachment" disabled={entry?.pickingAttachment || !!entry?.sending} aria-expanded={attachmentMenu} onClick={() => { api.dispatch({ type: "composerError", sessionId }); setAttachmentMenu(open => !open) }}>{entry?.pickingAttachment ? "…" : "+"}</button>}
      {load && update && <button type="button" className="tool-model" aria-label="Change conversation model" disabled={entry?.updatingModel || !!entry?.sending} onClick={() => setChoosing(true)}>{model?.model ?? "Bot default"} <span aria-hidden="true">⌄</span></button>}
      {dictation && <button type="button" aria-label={listening ? "Finish dictation" : "Dictate message"} aria-pressed={listening} onClick={() => void dictate()}>
        {listening ? "■ Finish" : <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><rect x="8.5" y="2" width="7" height="13" rx="3.5"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4m-3 0h6"/></svg>}
      </button>}
    </div>
    {attachmentMenu && <div className="composer-files" role="group" aria-label="Attachment source">
      {(["photos", "files"] as const).map(source => <button type="button" key={source} onClick={() => {
        setAttachmentMenu(false)
        field.current?.blur()
        api.pickAttachment?.(sessionId, source)
      }}>{source === "photos" ? "Photos" : "Files"}</button>)}
    </div>}
    {!!entry?.attachments?.length && <div className="composer-files">{entry.attachments.map(file =>
      <button type="button" key={file.id} aria-label={`Remove ${file.name}`} disabled={!!entry.sending} onClick={() => api.removeAttachment?.(sessionId, file.id)}>{file.image && <MessageImages images={[file.image]} label={file.name} />}{file.name} ×</button>
    )}</div>}
    {choosing && load && update && <SessionModelDialog botId={botId} initial={model} load={load} save={choice => update(sessionId, choice)} onClose={() => setChoosing(false)} />}
  </>
}
