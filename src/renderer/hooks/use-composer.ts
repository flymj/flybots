import { useState, useSyncExternalStore } from "react"
import type { StagedView } from "../../shared/attachments.ts"
import { ComposerDraft } from "../state/composer-drafts.ts"
import type { Staging } from "./use-staging.ts"

/** Shared send rules for desktop Agent and group conversations. */
export function useComposer(draft: ComposerDraft | undefined, enabled: boolean, staging: Staging | undefined, onSend: (text: string, files: StagedView[]) => Promise<boolean>) {
  const [fallback] = useState(() => new ComposerDraft())
  const current = draft ?? fallback
  const { text, sending, problem } = useSyncExternalStore(current.subscribe, current.snapshot, current.snapshot)
  const files = staging?.staged ?? []
  const hasFiles = files.length > 0
  const canSend = enabled && !sending && !staging?.busy && (hasFiles || text.trim() !== "")
  const send = async (): Promise<boolean> => {
    if (!canSend) return false
    const deliver = () => onSend(text.trim(), files)
    return current.submit(() => staging === undefined ? deliver() : staging.submit(files, deliver))
  }
  return { text, setText: current.edit, sending, problem, hasFiles, canSend, send }
}
