import { MessageImages } from "./MessageImages.tsx"
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { Icon } from "../shared/Icon.tsx"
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

export function ComposerTools({ api, sessionId, botId, model, load, dictation, field, listening, setListening }: {
  api: WorkspaceApi
  sessionId: string
  botId: string
  model?: AgentSessionModelOverride | undefined
  load?: QcaGateway["sessionModels"]
  dictation?: ComposerDictation | undefined
  field: RefObject<HTMLTextAreaElement | null>
  listening: boolean
  setListening(listening: boolean): void
}) {
  const entry = api.state.conversations[sessionId]
  const attachButton = useRef<HTMLButtonElement>(null)
  const sources = useRef<HTMLDivElement>(null)
  const [attachmentMenu, setAttachmentMenu] = useState(false)
  const [choosing, setChoosing] = useState(false)
  useEffect(() => {
    if (!attachmentMenu) return
    // A tall draft may leave the new source buttons below the visible keyboard.
    sources.current?.scrollIntoView?.({ block: "nearest" })
    const outside = (event: MouseEvent) => {
      if (event.target instanceof Node && !attachButton.current?.contains(event.target) && !sources.current?.contains(event.target)) {
        setAttachmentMenu(false)
      }
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      setAttachmentMenu(false)
      attachButton.current?.focus()
    }
    // Dismissing on pointerdown would move the bottom-aligned toolbar out
    // from under a tap on another tool before its click can land.
    document.addEventListener("click", outside, true)
    document.addEventListener("keydown", escape)
    return () => {
      document.removeEventListener("click", outside, true)
      document.removeEventListener("keydown", escape)
    }
  }, [attachmentMenu])

  // This component is keyed by session. A late transcript from a dismissed
  // composer can neither replace a new draft nor focus a different field.
  const active = useRef(false)
  const discard = useRef(false)
  const [finishing, setFinishing] = useState(false)
  useLayoutEffect(() => () => {
    if (!active.current) return
    active.current = false
    setListening(false)
    void dictation?.cancel().catch(() => {})
  }, [dictation, setListening])
  const dictationError = (cause: unknown) => {
    if (active.current) api.dispatch({ type: "composerError", sessionId, error: cause instanceof Error ? cause.message : "Dictation failed. Try again." })
  }
  const endDictation = async (cancel: boolean) => {
    if (!dictation || !active.current || finishing) return
    discard.current = cancel
    setFinishing(true)
    try { await (cancel ? dictation.cancel() : dictation.stop()) }
    catch (cause) { dictationError(cause); setFinishing(false) }
  }
  const dictate = async () => {
    if (!dictation || active.current) return
    setAttachmentMenu(false)
    api.dispatch({ type: "composerError", sessionId })
    active.current = true
    discard.current = false
    setListening(true)
    try {
      // Keep focus so the native recognizer can use the active keyboard language.
      const { text } = await dictation.start()
      const input = field.current
      if (!active.current || discard.current || !input || !text) return
      const start = input.selectionStart
      const next = input.value.slice(0, start) + text + input.value.slice(input.selectionEnd)
      api.dispatch({ type: "draft", sessionId, text: next })
      requestAnimationFrame(() => {
        if (input.isConnected && input.value === next) input.setSelectionRange(start + text.length, start + text.length)
      })
    } catch (cause) { dictationError(cause) }
    finally {
      if (active.current) {
        active.current = false
        setFinishing(false)
        setListening(false)
      }
    }
  }

  const update = api.updateSessionModel
  const modelLabel = model?.model ?? "Bot default"
  return <>
    <div className="composer-tools" role="group" aria-label="Message tools"
      onPointerDown={event => { if (document.activeElement === field.current) event.preventDefault() }}
      onMouseDown={event => { if (document.activeElement === field.current) event.preventDefault() }}>
      {!listening && (api.pickAttachment || api.a2aPickFiles) && <button type="button" className="tool-attach" ref={attachButton}
        aria-label="Add attachment" title="Add attachment" disabled={entry?.pickingAttachment || !!entry?.sending}
        aria-expanded={api.a2aPickFiles ? undefined : attachmentMenu} onClick={() => {
          if (api.a2aPickFiles) {
            field.current?.blur()
            api.a2aPickFiles(sessionId)
            return
          }
          api.dispatch({ type: "composerError", sessionId })
          setAttachmentMenu(open => !open)
        }}>
        {entry?.pickingAttachment ? <span className="spinner" aria-hidden="true" /> : <Icon name="paperclip" size={20} />}
      </button>}
      {!listening && load && update && <button type="button" className="tool-model"
        aria-label="Change conversation model" title={modelLabel}
        disabled={entry?.updatingModel || !!entry?.sending} onClick={() => { setAttachmentMenu(false); setChoosing(true) }}>
        <span>{modelLabel}</span><Icon name="chevron-down" size={14} />
      </button>}
      {dictation && listening && <button type="button" aria-label="Cancel dictation" disabled={finishing}
        onClick={() => void endDictation(true)}><Icon name="close" />Cancel</button>}
      {dictation && <button type="button" className="tool-mic"
        aria-label={listening ? "Finish dictation" : "Dictate message"} aria-pressed={listening} disabled={finishing || !!entry?.sending}
        onClick={() => void (listening ? endDictation(false) : dictate())}>
        {listening ? <><Icon name="stop" size={16} />{finishing ? "Finishing…" : "Finish"}</> : <Icon name="mic" size={20} />}
      </button>}
    </div>
    {attachmentMenu && <div ref={sources} className="composer-files" role="group" aria-label="Attachment source">
      {(["photos", "files"] as const).map(source => <button type="button" key={source}
        onMouseDown={event => event.preventDefault()}
        onClick={() => {
          setAttachmentMenu(false)
          field.current?.blur()
          api.pickAttachment?.(sessionId, source)
        }}>
        <Icon name={source === "photos" ? "image" : "file"} />{source === "photos" ? "Photos" : "Files"}
      </button>)}
    </div>}
    {!!entry?.attachments?.length && <div className="composer-files" role="group" aria-label="Attachments">{entry.attachments.map(file =>
      <div className="composer-file" key={file.id}>
        {file.image ? <MessageImages images={[file.image]} label={file.name} /> : <Icon name="file" />}
        <span className="composer-file-name" title={file.name}>{file.name}</span>
        <button type="button" className="composer-remove" aria-label={`Remove ${file.name}`} disabled={!!entry.sending}
          onClick={() => api.removeAttachment?.(sessionId, file.id)}><Icon name="close" size={16} /></button>
      </div>
    )}</div>}
    {choosing && load && update && <SessionModelDialog botId={botId} initial={model} load={load} save={choice => update(sessionId, choice)} onClose={() => setChoosing(false)} />}
  </>
}
