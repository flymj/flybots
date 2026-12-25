import { useImperativeHandle, useRef, type Ref } from "react"
import type { ComposerGate } from "../state/chat.ts"
import { Icon } from "../../shared/Icon.tsx"
import type { ComposerDraft } from "../state/composer-drafts.ts"
import { useComposer, useQuoteFocus } from "../hooks/use-composer.ts"
import { withQuote } from "../state/quote.ts"
import { QuoteChip } from "./MessageActions.tsx"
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
  draft?: ComposerDraft
  /** Starts a voice call. Absent: no realtime voice model is set up. `null`: one is open. */
  onVoice?: (() => void) | null | undefined
}

export function Composer({ ref, gate, agentName, onSend, onCancel, notice, onDismissNotice, staging, imagesReason = null, draft, onVoice }: Props) {
  const enabled = gate.enabled && agentName !== null
  const { text, setText, quote, setQuote, send, sending, canSend, hasFiles, problem } = useComposer(draft, enabled, staging, onSend)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  useQuoteFocus(quote, textareaRef)
  useImperativeHandle(ref, () => ({
    fill(text) {
      setText(text)
      // Agent settings can close in the same click. Focus once the modal has closed.
      requestAnimationFrame(() => textareaRef.current?.focus())
    },
  }), [setText])
  return (
    <div className="composer" data-ime-anchor="">
      {notice !== null && <p className="note warn" role="alert">{notice}{onDismissNotice !== undefined && <> <button className="quiet" onClick={onDismissNotice}>Dismiss</button></>}</p>}
      {gate.reason !== null && (
        <p className="note">{gate.reason}</p>
      )}
      {problem !== null && <p className="note warn" role="alert">{problem}</p>}
      {staging?.busy && <p className="note" role="status">Preparing attachments…</p>}
      {staging !== undefined && staging.problems.length > 0 && (
        <div className="note warn attach-problems" role="alert">{staging.problems.map((problem) => <p key={problem}>{problem}</p>)}<button type="button" className="quiet" onClick={staging.dismissProblems}>Dismiss</button></div>
      )}
      {staging !== undefined && <StagedChips staged={staging.staged} progress={staging.progress} locked={sending} onRemove={staging.remove} />}
      {quote !== null && <QuoteChip quote={quote} disabled={sending} onRemove={() => setQuote(null)} />}
      <div className="composer-row">
        {staging === undefined && imagesReason !== null && <button type="button" className="attach-button" aria-label="Attach files or pictures (not available)" title={imagesReason} disabled>
          <Icon name="paperclip" size={18} />
        </button>}
        {staging !== undefined && <button type="button" className="attach-button" aria-label="Attach files or pictures" title="Attach files or pictures (PDF, documents, PNG/JPEG/WebP/GIF — or drop them here, or paste one)" disabled={!enabled || sending || staging.busy} onClick={() => void staging.choose()}>
          <Icon name="paperclip" size={18} />
        </button>}
        <textarea ref={textareaRef} rows={2} value={text} disabled={!enabled} aria-label="Message" aria-description="Enter to send, Shift+Enter for a new line" maxLength={64000 - (quote === null ? 0 : withQuote(quote, "").length + 2)}
          placeholder={agentName === null ? "No Agent selected" : `Message ${agentName}`}
          onChange={(event) => setText(event.target.value)}
          onPaste={(event) => {
            // A picture on the clipboard is read by the main process when asked; text pastes as it always did.
            if (staging === undefined || !enabled) return
            if (Array.from(event.clipboardData.items).some((item) => item.kind === "file" && item.type.startsWith("image/"))) { event.preventDefault(); void staging.paste() }
          }}
          onKeyDown={(event) => { if (shouldSend({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode }, text, enabled, hasFiles)) { event.preventDefault(); if (!event.repeat) void send() } }} />
        {onVoice !== undefined && <button type="button" className="attach-button" aria-label="语音通话" title={onVoice === null ? "正在通话" : `和 ${agentName ?? "Agent"} 语音通话`} disabled={!enabled || onVoice === null} onClick={() => onVoice?.()}>
          <Icon name="phone" size={18} />
        </button>}
        {gate.canCancel && <button type="button" className="quiet" aria-label="Stop the run" onClick={onCancel}>Stop</button>}
        {!gate.canCancel && gate.cancelling === true && <button type="button" className="quiet" aria-label="Stopping the run" disabled>Stopping…</button>}
        <button type="button" className="primary" disabled={!canSend} aria-keyshortcuts="Enter" title="Enter to send, Shift+Enter for a new line"
          onMouseDown={(event) => event.preventDefault()} onClick={() => void send()}>Send</button>
      </div>
    </div>
  )
}
