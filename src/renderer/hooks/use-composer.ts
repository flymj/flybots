import { useEffect, useRef, useState, type RefObject, useSyncExternalStore } from "react"
import type { StagedView } from "../../shared/attachments.ts"
import { withQuote } from "../state/quote.ts"
import { ComposerDraft } from "../state/composer-drafts.ts"
import type { Staging } from "./use-staging.ts"

/** Choosing a message to answer puts the caret where the answer goes. Coming back to a draft that has one does not. */
export function useQuoteFocus(quote: object | null, area: RefObject<HTMLTextAreaElement | null>): void {
  const seen = useRef(quote)
  useEffect(() => {
    if (quote !== null && quote !== seen.current) area.current?.focus()
    seen.current = quote
  }, [quote, area])
}

/** Shared send rules for desktop Agent and group conversations. */
export function useComposer(draft: ComposerDraft | undefined, enabled: boolean, staging: Staging | undefined, onSend: (text: string, files: StagedView[]) => Promise<boolean>) {
  const [fallback] = useState(() => new ComposerDraft())
  const current = draft ?? fallback
  const { text, sending, problem, quote } = useSyncExternalStore(current.subscribe, current.snapshot, current.snapshot)
  const files = staging?.staged ?? []
  const hasFiles = files.length > 0
  const canSend = enabled && !sending && !staging?.busy && (hasFiles || text.trim() !== "")
  const send = async (): Promise<boolean> => {
    if (!canSend) return false
    const deliver = () => onSend(withQuote(quote, text.trim()), files)
    return current.submit(() => staging === undefined ? deliver() : staging.submit(files, deliver))
  }
  return { text, setText: current.edit, quote, setQuote: current.answer, sending, problem, hasFiles, canSend, send }
}
