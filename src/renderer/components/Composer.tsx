import { useState } from "react"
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
}

export function Composer({ gate, agentName, onSend, onCancel, notice, onDismissNotice }: Props) {
  const [text, setText] = useState("")
  const enabled = gate.enabled && agentName !== null
  const send = async (): Promise<void> => {
    const value = text.trim()
    if (value === "" || !enabled) return
    if (await onSend(value)) setText("")
  }
  return (
    <div className="composer" data-ime-anchor="">
      {notice !== null && <p className="note warn" role="alert">{notice}{onDismissNotice !== undefined && <> <button className="quiet" onClick={onDismissNotice}>Dismiss</button></>}</p>}
      {gate.reason !== null && (
        <p className="note">{gate.reason}{gate.canCancel && <> <button className="quiet" onClick={onCancel}>Cancel the run</button></>}</p>
      )}
      <div className="composer-row">
        <textarea rows={2} value={text} disabled={!enabled} aria-label="Message" maxLength={64000}
          placeholder={agentName === null ? "No Agent selected" : `Message ${agentName}`}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (shouldSend({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode }, text, enabled)) { event.preventDefault(); void send() } }} />
        <button className="primary" disabled={!enabled || text.trim() === ""} onClick={() => void send()}>Send</button>
      </div>
    </div>
  )
}
