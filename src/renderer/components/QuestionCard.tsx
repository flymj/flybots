import { useEffect, useState } from "react"
import { shouldSend } from "../state/composer.ts"

export function QuestionCard({ text, choices, busy, onReply }: { text: string; choices: string[]; busy: boolean; onReply(message: string): void }) {
  const [draft, setDraft] = useState("")
  useEffect(() => setDraft(""), [text])
  return (
    <div className="card question" role="group" aria-label="The Agent asks">
      <p className="card-text">{text}</p>
      {choices.length > 0 && (
        <div className="choices">{choices.map((choice) => <button key={choice} disabled={busy} onClick={() => onReply(choice)}>{choice}</button>)}</div>
      )}
      <div className="reply">
        <textarea rows={2} value={draft} disabled={busy} placeholder="Your answer" aria-label="Your answer" maxLength={4000}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => { if (shouldSend({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode }, draft, !busy)) { event.preventDefault(); onReply(draft.trim()) } }} />
        <button className="primary" disabled={busy || draft.trim() === ""} onClick={() => onReply(draft.trim())}>Reply</button>
      </div>
    </div>
  )
}
