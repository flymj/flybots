import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react"
import type { ComposerGate } from "../state/chat.ts"
import { shouldSend } from "../state/composer.ts"
import type { StagedView } from "../../shared/attachments.ts"
import type { Staging } from "../hooks/use-staging.ts"
import { StagedChips } from "./Attachments.tsx"

export interface ComposerHandle {
  fill(text: string): void
}

interface Props {
  ref?: Ref<ComposerHandle> | undefined
  gate: ComposerGate
  agentName: string | null
  /** Resolves true when the message was accepted (the draft is then cleared). */
  onSend(text: string, images: StagedView[]): Promise<boolean>
  /** Pictures waiting to be sent (an Agent whose engine takes them). Absent: none can be attached (`imagesReason` says why, when it is worth saying). */
  staging?: Staging
  imagesReason?: string | null
  onCancel(): void
  notice: string | null
  onDismissNotice?(): void
  /** What this conversation had typed when it was left. The composer is remounted per conversation, so this is where its draft comes back from. */
  draft?: string
  /** Reports every change of the draft; the caller keeps it per conversation. */
  onDraft?(text: string): void
}

export function Composer({ ref, gate, agentName, onSend, onCancel, notice, onDismissNotice, staging, imagesReason = null, draft = "", onDraft }: Props) {
  const [text, setText] = useState(draft)
  const [sending, setSending] = useState(false)
  const inFlight = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { onDraft?.(text) }, [text, onDraft])
  useImperativeHandle(ref, () => ({
    fill(text) {
      setText(text)
      // Agent settings can close in the same click. Focus once the modal has closed.
      requestAnimationFrame(() => textareaRef.current?.focus())
    },
  }), [])
  const enabled = gate.enabled && agentName !== null
  const send = async (): Promise<void> => {
    const value = text.trim()
    const images = staging?.staged ?? []
    if ((value === "" && images.length === 0) || !enabled || inFlight.current) return
    inFlight.current = true
    setSending(true)
    try {
      const deliver = () => onSend(value, images)
      const accepted = await (staging === undefined ? deliver() : staging.submit(images, deliver))
      if (accepted) { setText(current => current.startsWith(text) ? current.slice(text.length) : current) }
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }
  return (
    <div className="composer" data-ime-anchor="">
      {notice !== null && <p className="note warn" role="alert">{notice}{onDismissNotice !== undefined && <> <button className="quiet" onClick={onDismissNotice}>Dismiss</button></>}</p>}
      {gate.reason !== null && (
        <p className="note">{gate.reason}</p>
      )}
      {staging !== undefined && staging.problems.length > 0 && (
        <div className="note warn attach-problems" role="alert">{staging.problems.map((problem) => <p key={problem}>{problem}</p>)}<button type="button" className="quiet" onClick={staging.dismissProblems}>Dismiss</button></div>
      )}
      {staging !== undefined && <StagedChips staged={staging.staged} progress={staging.progress} locked={sending} onRemove={staging.remove} />}
      <div className="composer-row">
        {staging === undefined && imagesReason !== null && <button type="button" className="attach-button" aria-label="Attach files or pictures (not available)" title={imagesReason} disabled>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M10.5 4.5 5.2 9.8a1.6 1.6 0 0 0 2.3 2.3l5.6-5.6a3 3 0 0 0-4.2-4.2L3.4 8a4.4 4.4 0 0 0 6.2 6.2l4-4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>
        </button>}
        {staging !== undefined && <button type="button" className="attach-button" aria-label="Attach files or pictures" title="Attach files or pictures (PDF, documents, PNG/JPEG/WebP/GIF — or drop them here, or paste one)" disabled={!enabled || sending || staging.busy} onClick={() => void staging.choose()}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M10.5 4.5 5.2 9.8a1.6 1.6 0 0 0 2.3 2.3l5.6-5.6a3 3 0 0 0-4.2-4.2L3.4 8a4.4 4.4 0 0 0 6.2 6.2l4-4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>
        </button>}
        <textarea ref={textareaRef} rows={2} value={text} disabled={!enabled} aria-label="Message" maxLength={64000}
          placeholder={agentName === null ? "No Agent selected" : `Message ${agentName}`}
          onChange={(event) => setText(event.target.value)}
          onPaste={(event) => {
            // A picture on the clipboard is read by the main process when asked; text pastes as it always did.
            if (staging === undefined || !enabled) return
            if (Array.from(event.clipboardData.items).some((item) => item.kind === "file" && item.type.startsWith("image/"))) { event.preventDefault(); void staging.paste() }
          }}
          onKeyDown={(event) => { if (shouldSend({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode }, text, enabled)) { event.preventDefault(); void send() } }} />
        {gate.canCancel && <button className="quiet" aria-label="Stop the run" onClick={onCancel}>Stop</button>}
        <button className="primary" disabled={!enabled || sending || (text.trim() === "" && (staging?.staged.length ?? 0) === 0)} onClick={() => void send()}>Send</button>
      </div>
    </div>
  )
}
