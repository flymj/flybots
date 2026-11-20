import { useEffect, useRef, useState } from "react"
import type { ComposerGate } from "../state/chat.ts"
import { shouldSend } from "../state/composer.ts"

interface Props {
  gate: ComposerGate
  agentName: string | null
  /** Resolves true when the message was accepted (the draft is then cleared). */
  onSend(text: string): Promise<boolean>
  onCancel(): void
  notice: string | null
  onDismissNotice?(): void
  prefill?: { nonce: number; text: string } | undefined
}

export function Composer({ gate, agentName, onSend, onCancel, notice, onDismissNotice, prefill }: Props) {
  const [text, setText] = useState("")
  const [sending, setSending] = useState(false)
  const inFlight = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (prefill === undefined) return
    setText(prefill.text)
    textareaRef.current?.focus()
  }, [prefill])
  const enabled = gate.enabled && agentName !== null
  const send = async (): Promise<void> => {
    const value = text.trim()
    if (value === "" || !enabled || inFlight.current) return
    inFlight.current = true
    setSending(true)
    try {
      if (await onSend(value)) setText(current => current.startsWith(text) ? current.slice(text.length) : current)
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
      <div className="composer-row">
        <textarea ref={textareaRef} rows={2} value={text} disabled={!enabled} aria-label="Message" maxLength={64000}
          placeholder={agentName === null ? "No Agent selected" : `Message ${agentName}`}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (shouldSend({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode }, text, enabled)) { event.preventDefault(); void send() } }} />
        {gate.canCancel && <button className="quiet" aria-label="Stop the run" onClick={onCancel}>Stop</button>}
        <button className="primary" disabled={!enabled || sending || text.trim() === ""} onClick={() => void send()}>Send</button>
      </div>
    </div>
  )
}
